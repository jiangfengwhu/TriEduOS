import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Clock,
  Cloud,
  Cpu,
  Eye,
  EyeOff,
  Gauge,
  KeyRound,
  Loader2,
  PlugZap,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCog,
  X,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import type {
  AIProviderId,
  AIProvidersResponse,
  AITestConnectionResponse,
  ClientAISettings,
  UserRole,
} from "../../shared/types";
import { useOptionalGlobalAgentShell } from "../agent/GlobalAgentProvider";
import { useI18n } from "../i18n/context";
import {
  createDefaultAISettings,
  DEFAULT_PROVIDER_MODELS,
  isBrowserConfigured,
} from "../lib/ai-settings";
import {
  AI_PROVIDER_MODEL_PRESETS,
  deleteSchoolAISettings,
  type ExternalAIProviderId,
  fetchSchoolAISettings,
  saveSchoolAISettings,
  SchoolAISettingsApiError,
  type SchoolAISettingsView,
  testSchoolAISettings,
} from "../lib/ai-settings-api";
import { testAIConnection } from "../lib/api";
import { fetchMyAIQuota, type MyAIQuotaResponse } from "../lib/ai-governance-api";
import { formatLocalDateTime } from "../lib/datetime";
import { useConfirm } from "./ui/ConfirmDialog";
import { Dialog } from "./ui/Dialog";

interface AIProviderModalProps {
  open: boolean;
  onClose: () => void;
  providersData: AIProvidersResponse | null;
  aiSettings: ClientAISettings;
  onSaveSettings: (next: ClientAISettings) => void;
  initialTab?: ModalScopeTab;
  userRole?: UserRole;
}

const EXTERNAL_PROVIDERS: ReadonlyArray<ExternalAIProviderId> = [
  "openai",
  "gemini",
  "anthropic",
  "custom",
];

type ModalScopeTab = "school" | "personal";

interface SchoolDraftState {
  provider: ExternalAIProviderId;
  model: string;
  baseUrl: string;
  apiKey: string;
  isEnabled: boolean;
}

function normalizeExternalProvider(raw: string | undefined): ExternalAIProviderId {
  if (raw === "openai" || raw === "gemini" || raw === "anthropic" || raw === "custom") {
    return raw;
  }
  return "openai";
}

export function normalizeComparableBaseUrl(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/\/+$/, "");
}

export function requiresApiKeyForSchoolEndpointChange(
  schoolView: Pick<SchoolAISettingsView, "configured" | "hasApiKey" | "provider" | "baseUrl"> | null,
  draft: Pick<SchoolDraftState, "provider" | "baseUrl" | "apiKey">,
): boolean {
  if (!schoolView || !schoolView.configured || !schoolView.hasApiKey) {
    return false;
  }
  if (draft.apiKey.trim() !== "") {
    return false;
  }
  const providerChanged = schoolView.provider !== draft.provider;
  const baseUrlChanged =
    normalizeComparableBaseUrl(schoolView.baseUrl) !==
    normalizeComparableBaseUrl(draft.baseUrl);
  return providerChanged || baseUrlChanged;
}

export function AIProviderModal({
  open,
  onClose,
  providersData,
  aiSettings,
  onSaveSettings,
  initialTab = "school",
  userRole,
}: AIProviderModalProps) {
  const { locale, t } = useI18n();
  const confirm = useConfirm();
  const globalAgentShell = useOptionalGlobalAgentShell();
  const resolvedRole = userRole ?? globalAgentShell?.userRole ?? globalAgentShell?.role;
  const canManageSchoolSettings = resolvedRole === "admin";
  const effectiveInitialTab: ModalScopeTab = canManageSchoolSettings ? initialTab : "personal";
  const titleId = useId();
  const modelPresetId = useId();
  const modelInputId = useId();
  const apiKeyInputId = useId();
  const baseUrlInputId = useId();
  const enabledSwitchId = useId();

  const [scopeTab, setScopeTab] = useState<ModalScopeTab>(effectiveInitialTab);

  // 当日平台配额状态（GET /api/ai/quota/me，失败时优雅降级不阻断弹窗）
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [quotaData, setQuotaData] = useState<MyAIQuotaResponse | null>(null);
  const [quotaUnavailable, setQuotaUnavailable] = useState(false);

  // 学校级共享配置状态
  const [schoolLoading, setSchoolLoading] = useState(false);
  const [schoolForbidden, setSchoolForbidden] = useState(false);
  const [schoolError, setSchoolError] = useState<string | null>(null);
  const [schoolView, setSchoolView] = useState<SchoolAISettingsView | null>(null);
  const [schoolDraft, setSchoolDraft] = useState<SchoolDraftState>({
    provider: "openai",
    model: DEFAULT_PROVIDER_MODELS.openai,
    baseUrl: "",
    apiKey: "",
    isEnabled: true,
  });
  const [schoolShowKey, setSchoolShowKey] = useState(false);
  const [schoolTesting, setSchoolTesting] = useState(false);
  const [schoolTestResult, setSchoolTestResult] = useState<AITestConnectionResponse | null>(null);
  const [schoolSaving, setSchoolSaving] = useState(false);
  const [schoolNotice, setSchoolNotice] = useState<string | null>(null);
  const [schoolBaseUrlError, setSchoolBaseUrlError] = useState<string | null>(null);

  // 个人浏览器临时覆盖状态
  const [draft, setDraft] = useState<ClientAISettings>(aiSettings);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AITestConnectionResponse | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [baseUrlError, setBaseUrlError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setScopeTab(effectiveInitialTab);
    setDraft(aiSettings);
    setShowKey(false);
    setTestResult(null);
    setSavedNotice(false);
    setBaseUrlError(null);

    setSchoolShowKey(false);
    setSchoolTestResult(null);
    setSchoolNotice(null);
    setSchoolError(null);
    setSchoolBaseUrlError(null);

    const controller = new AbortController();
    if (!canManageSchoolSettings) {
      setSchoolLoading(false);
      setSchoolForbidden(true);
      setSchoolView(null);
    } else {
      setSchoolLoading(true);
      setSchoolForbidden(false);
      void fetchSchoolAISettings(controller.signal)
        .then((view) => {
          setSchoolView(view);
          const prov = normalizeExternalProvider(view.provider);
          setSchoolDraft({
            provider: prov,
            model: view.model || DEFAULT_PROVIDER_MODELS[prov],
            baseUrl: view.baseUrl || "",
            apiKey: "",
            isEnabled: view.configured ? view.isEnabled : true,
          });
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          if (err instanceof SchoolAISettingsApiError && (err.status === 401 || err.status === 403)) {
            setSchoolForbidden(true);
            setScopeTab("personal");
            return;
          }
          setSchoolError(err instanceof Error ? err.message : t.ai.errorMessage);
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setSchoolLoading(false);
          }
        });
    }

    setQuotaLoading(true);
    setQuotaUnavailable(false);
    void fetchMyAIQuota(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setQuotaData(res);
        setQuotaUnavailable(Boolean(res.degraded));
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setQuotaData(null);
        setQuotaUnavailable(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setQuotaLoading(false);
        }
      });

    return () => controller.abort();
  }, [open, effectiveInitialTab, canManageSchoolSettings, aiSettings, t.ai.errorMessage]);

  if (!open) return null;

  const selectedId = draft.activeProvider;
  const isExternal = EXTERNAL_PROVIDERS.includes(selectedId as ExternalAIProviderId);
  const currentConfig =
    selectedId !== "mock"
      ? (draft.providers[selectedId] ?? { apiKey: "", model: "", baseUrl: "" })
      : { apiKey: "", model: "trieduos-k12-dev-mock-v1", baseUrl: "" };

  const providersList = providersData?.providers ?? [
    {
      id: "openai" as const,
      name: "OpenAI",
      model: DEFAULT_PROVIDER_MODELS.openai,
      configured: false,
      healthy: false,
      isDefault: true,
      mode: "external-api" as const,
      capabilities: { chat: true, streaming: true, systemPrompt: true, maxContextTokens: 128000 },
    },
    {
      id: "gemini" as const,
      name: "Google Gemini",
      model: DEFAULT_PROVIDER_MODELS.gemini,
      configured: false,
      healthy: false,
      isDefault: false,
      mode: "external-api" as const,
      capabilities: { chat: true, streaming: true, systemPrompt: true, maxContextTokens: 1000000 },
    },
    {
      id: "anthropic" as const,
      name: "Anthropic Claude",
      model: DEFAULT_PROVIDER_MODELS.anthropic,
      configured: false,
      healthy: false,
      isDefault: false,
      mode: "external-api" as const,
      capabilities: { chat: true, streaming: true, systemPrompt: true, maxContextTokens: 200000 },
    },
    {
      id: "custom" as const,
      name: "Custom OpenAI-Compatible",
      model: DEFAULT_PROVIDER_MODELS.custom,
      configured: false,
      healthy: false,
      isDefault: false,
      mode: "external-api" as const,
      capabilities: { chat: true, streaming: true, systemPrompt: true, maxContextTokens: 128000 },
    },
    {
      id: "mock" as const,
      name: "TriEduOS Local Dev AI",
      model: "trieduos-k12-dev-mock-v1",
      configured: true,
      healthy: true,
      isDefault: false,
      mode: "local-fallback" as const,
      capabilities: { chat: true, streaming: false, systemPrompt: true, maxContextTokens: 8192 },
    },
  ];

  const externalProviderCards = providersList.filter((p) => p.id !== "mock");
  const schoolPresets = AI_PROVIDER_MODEL_PRESETS[schoolDraft.provider] ?? [];
  const personalPresets =
    selectedId !== "mock" ? (AI_PROVIDER_MODEL_PRESETS[selectedId] ?? []) : [];

  const modeLabel = (mode: "external-api" | "local-fallback") => {
    if (mode === "external-api") return t.ai.modeExternal;
    return t.ai.modeFallback;
  };

  function validateUrlField(providerId: AIProviderId, raw: string): string | null {
    const trimmed = raw.trim();
    if (providerId === "custom" && !trimmed) {
      return t.ai.customBaseUrlRequired;
    }
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return t.ai.customBaseUrlInvalid;
      }
    } catch {
      return t.ai.customBaseUrlInvalid;
    }
    return null;
  }

  // ==================== 学校级配置操作 ====================

  function updateSchoolField<K extends keyof SchoolDraftState>(key: K, value: SchoolDraftState[K]) {
    setSchoolNotice(null);
    setSchoolError(null);
    setSchoolTestResult(null);
    if (key === "baseUrl") setSchoolBaseUrlError(null);
    setSchoolDraft((prev) => ({ ...prev, [key]: value }));
  }

  function handleSelectSchoolProvider(nextProvider: ExternalAIProviderId) {
    setSchoolNotice(null);
    setSchoolError(null);
    setSchoolTestResult(null);
    setSchoolBaseUrlError(null);
    setSchoolDraft((prev) => ({
      ...prev,
      provider: nextProvider,
      model: DEFAULT_PROVIDER_MODELS[nextProvider],
      baseUrl: nextProvider === schoolView?.provider ? schoolView.baseUrl : "",
    }));
  }

  async function handleTestSchoolConnection() {
    const urlErr = validateUrlField(schoolDraft.provider, schoolDraft.baseUrl);
    if (urlErr) {
      setSchoolBaseUrlError(urlErr);
      return;
    }
    if (requiresApiKeyForSchoolEndpointChange(schoolView, schoolDraft)) {
      setSchoolError(t.ai.schoolEndpointChangeRequiresApiKey);
      return;
    }
    setSchoolTesting(true);
    setSchoolTestResult(null);
    setSchoolError(null);
    try {
      const res = await testSchoolAISettings({
        provider: schoolDraft.provider,
        model: schoolDraft.model.trim() || undefined,
        apiKey: schoolDraft.apiKey.trim() || undefined,
        baseUrl: schoolDraft.baseUrl.trim() || undefined,
      });
      setSchoolTestResult(res);
      if (res.ok && schoolView) {
        setSchoolView({ ...schoolView, lastTestStatus: "ok", lastTestedAt: new Date().toISOString() });
      }
    } catch (err) {
      setSchoolTestResult({
        ok: false,
        provider: schoolDraft.provider,
        model: schoolDraft.model,
        latencyMs: 0,
        error: err instanceof Error ? err.message : t.ai.testFailed,
      });
    } finally {
      setSchoolTesting(false);
    }
  }

  async function handleSaveSchool() {
    const urlErr = validateUrlField(schoolDraft.provider, schoolDraft.baseUrl);
    if (urlErr) {
      setSchoolBaseUrlError(urlErr);
      return;
    }
    if (requiresApiKeyForSchoolEndpointChange(schoolView, schoolDraft)) {
      setSchoolError(t.ai.schoolEndpointChangeRequiresApiKey);
      return;
    }
    setSchoolError(null);
    setSchoolNotice(null);

    if (schoolDraft.isEnabled && schoolTestResult?.ok !== true) {
      const proceed = await confirm({
        title: t.ai.schoolTestRequiredTitle,
        description: t.ai.schoolTestRequiredDesc,
        variant: "primary",
      });
      if (!proceed) return;
    }

    setSchoolSaving(true);
    try {
      const saved = await saveSchoolAISettings({
        provider: schoolDraft.provider,
        model: schoolDraft.model.trim() || DEFAULT_PROVIDER_MODELS[schoolDraft.provider],
        baseUrl: schoolDraft.baseUrl.trim(),
        apiKey: schoolDraft.apiKey.trim() || undefined,
        isEnabled: schoolDraft.isEnabled,
      });
      setSchoolView(saved);
      setSchoolDraft((prev) => ({ ...prev, apiKey: "" }));
      setSchoolNotice(t.ai.schoolSavedNotice);
    } catch (err) {
      setSchoolError(err instanceof Error ? err.message : t.ai.errorMessage);
    } finally {
      setSchoolSaving(false);
    }
  }

  async function handleClearSchoolConfig() {
    const ok = await confirm({
      title: t.ai.schoolClearConfirmTitle,
      description: t.ai.schoolClearConfirmDesc,
      variant: "danger",
    });
    if (!ok) return;
    setSchoolSaving(true);
    setSchoolError(null);
    setSchoolNotice(null);
    try {
      await deleteSchoolAISettings();
      setSchoolView((prev) =>
        prev
          ? {
              ...prev,
              configured: false,
              hasApiKey: false,
              keyHint: "",
              isEnabled: false,
              lastTestStatus: "",
              lastTestedAt: null,
              effectiveSource: "mock",
            }
          : null,
      );
      setSchoolDraft({
        provider: "openai",
        model: DEFAULT_PROVIDER_MODELS.openai,
        baseUrl: "",
        apiKey: "",
        isEnabled: true,
      });
      setSchoolTestResult(null);
      setSchoolNotice(t.ai.schoolDeletedNotice);
    } catch (err) {
      setSchoolError(err instanceof Error ? err.message : t.ai.errorMessage);
    } finally {
      setSchoolSaving(false);
    }
  }

  // ==================== 个人临时覆盖操作 ====================

  function updateField(field: "apiKey" | "model" | "baseUrl", value: string) {
    if (selectedId === "mock") return;
    setSavedNotice(false);
    setTestResult(null);
    if (field === "baseUrl") setBaseUrlError(null);
    setDraft((prev) => ({
      ...prev,
      providers: {
        ...prev.providers,
        [selectedId]: {
          ...prev.providers[selectedId],
          [field]: value,
        },
      },
    }));
  }

  function validateCustomBaseUrl(): boolean {
    const err = validateUrlField(selectedId, selectedId !== "mock" ? draft.providers[selectedId].baseUrl : "");
    setBaseUrlError(err);
    return err === null;
  }

  async function handleTestConnection() {
    if (!validateCustomBaseUrl()) return;
    setTesting(true);
    setTestResult(null);
    try {
      const cfg = selectedId !== "mock" ? draft.providers[selectedId] : undefined;
      const result = await testAIConnection({
        provider: selectedId,
        model: cfg?.model.trim() || undefined,
        apiKey: cfg?.apiKey.trim() || undefined,
        baseUrl: cfg?.baseUrl.trim() || undefined,
      });
      setTestResult(result);
    } catch (err) {
      setTestResult({
        ok: false,
        provider: selectedId,
        model: currentConfig.model,
        latencyMs: 0,
        error: err instanceof Error ? err.message : t.ai.testFailed,
      });
    } finally {
      setTesting(false);
    }
  }

  function handleSavePersonal() {
    if (!validateCustomBaseUrl()) return;
    onSaveSettings(draft);
    setSavedNotice(true);
  }

  async function handleResetPersonal() {
    const ok = await confirm({
      title: t.confirm.resetAISettingsTitle,
      description: t.confirm.resetAISettingsDesc,
      variant: "danger",
    });
    if (!ok) return;
    const fresh = createDefaultAISettings();
    setDraft(fresh);
    setTestResult(null);
    setSavedNotice(false);
    setBaseUrlError(null);
    onSaveSettings(fresh);
  }

  const effectiveSourceLabel =
    schoolView?.effectiveSource === "school"
      ? t.ai.sourceSchool
      : schoolView?.effectiveSource === "env"
        ? t.ai.sourceEnv
        : t.ai.sourceMock;

  const hasPersonalByok = isBrowserConfigured(aiSettings.activeProvider, aiSettings);
  const quotaPct =
    quotaData && !quotaData.unlimited && quotaData.dailyTokenLimit > 0
      ? Math.min(100, Math.round((quotaData.todayPlatformTokens / quotaData.dailyTokenLimit) * 100))
      : 0;
  const formattedResetAt = quotaData?.resetAt
    ? formatLocalDateTime(quotaData.resetAt, locale)
    : "";

  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId} maxWidthClassName="max-w-3xl">
      {/* Header */}
      <div className="flex items-start justify-between border-b border-[var(--surface-border)] px-6 py-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <h2 id={titleId} className="text-base font-semibold tracking-tight text-[var(--ink-primary)]">
              {t.ai.modalTitle}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ink-muted)] sm:text-sm">{t.ai.modalSubtitle}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          aria-label={t.ai.close}
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Daily Platform AI Quota & BYOK Status Banner */}
      <div
        data-testid="ai-modal-quota-banner"
        className="border-b border-[var(--surface-border)] bg-[var(--surface-canvas)] px-6 py-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Gauge className="h-4 w-4 text-[var(--role-primary)]" />
            <span className="text-xs font-semibold text-[var(--ink-primary)]">
              {t.ai.quotaCardTitle}
            </span>
            {quotaData && !quotaUnavailable && (
              <span className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                {quotaData.policyRole && quotaData.policyRole !== "*"
                  ? t.ai.quotaScopeRole
                  : t.ai.quotaScopeSchool}
              </span>
            )}
            {quotaData && !quotaUnavailable && quotaData.unlimited && (
              <span className="rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--tone-success-ink)]">
                {t.ai.quotaUnlimitedBadge}
              </span>
            )}
            {quotaData && !quotaUnavailable && quotaData.exceeded && (
              <span className="rounded-full border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--tone-danger-ink)]">
                {t.ai.quotaExceededBadge}
              </span>
            )}
          </div>
          <span
            data-testid="ai-modal-key-source-badge"
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
              hasPersonalByok
                ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                : "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
            }`}
          >
            <KeyRound className="h-3 w-3" />
            <span>{hasPersonalByok ? t.ai.quotaSourceByokBadge : t.ai.quotaSourcePlatformBadge}</span>
          </span>
        </div>

        {quotaLoading ? (
          <div className="mt-2 flex items-center gap-1.5 text-xs text-[var(--ink-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>{t.ai.quotaLoading}</span>
          </div>
        ) : quotaUnavailable || !quotaData ? (
          <p className="mt-1.5 text-xs text-[var(--ink-muted)]">{t.ai.quotaUnavailable}</p>
        ) : (
          <div className="mt-2.5 space-y-2">
            {!quotaData.unlimited && quotaData.dailyTokenLimit > 0 ? (
              <>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
                  <div
                    data-testid="ai-modal-quota-progress"
                    className={`h-full rounded-full transition-[width] ${
                      quotaData.exceeded
                        ? "bg-[var(--tone-danger-ink)]"
                        : quotaPct >= 80
                          ? "bg-[var(--tone-warning-ink)]"
                          : "bg-[var(--role-primary)]"
                    }`}
                    style={{ width: `${quotaPct}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
                  <div className="flex flex-wrap items-center gap-3 tabular-nums">
                    <span>
                      {t.ai.quotaUsedLabel}:{" "}
                      <strong className="font-semibold text-[var(--ink-primary)]">
                        {quotaData.todayPlatformTokens.toLocaleString()}
                      </strong>
                    </span>
                    <span>
                      {t.ai.quotaRemainingLabel}:{" "}
                      <strong
                        className={`font-semibold ${
                          quotaData.exceeded
                            ? "text-[var(--tone-danger-ink)]"
                            : "text-[var(--ink-primary)]"
                        }`}
                      >
                        {(quotaData.remainingTokens ?? 0).toLocaleString()}
                      </strong>
                    </span>
                    <span>
                      {t.ai.quotaLimitLabel}:{" "}
                      <strong className="font-semibold text-[var(--ink-primary)]">
                        {quotaData.dailyTokenLimit.toLocaleString()}
                      </strong>
                    </span>
                  </div>
                  {formattedResetAt && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-muted)]">
                      <Clock className="h-3 w-3" />
                      <span>
                        {t.ai.quotaResetAtLabel}: {formattedResetAt}
                      </span>
                    </span>
                  )}
                </div>
              </>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
                <span className="tabular-nums">
                  {t.ai.quotaUsedLabel}:{" "}
                  <strong className="font-semibold text-[var(--ink-primary)]">
                    {quotaData.todayPlatformTokens.toLocaleString()}
                  </strong>{" "}
                  tokens
                </span>
                {formattedResetAt && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-muted)]">
                    <Clock className="h-3 w-3" />
                    <span>
                      {t.ai.quotaResetAtLabel}: {formattedResetAt}
                    </span>
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <p className="text-[11px] leading-relaxed text-[var(--ink-muted)]">
                {t.ai.quotaByokExemptHint}
              </p>
              {quotaData.exceeded && !hasPersonalByok && scopeTab !== "personal" && (
                <button
                  type="button"
                  data-testid="ai-modal-switch-byok"
                  onClick={() => setScopeTab("personal")}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-[var(--role-primary-hover)]"
                >
                  <KeyRound className="h-3 w-3" />
                  <span>{t.ai.quotaExceededByokCta}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Scope Tabs: School Shared Config (admin only) vs Personal Browser Override */}
      <div className="border-b border-[var(--surface-border)] bg-[var(--surface-muted)]/35 px-6 py-3">
        <div role="tablist" className="inline-flex rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-1">
          {canManageSchoolSettings && (
            <button
              type="button"
              role="tab"
              aria-selected={scopeTab === "school"}
              onClick={() => setScopeTab("school")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                scopeTab === "school"
                  ? "bg-[var(--role-primary)] text-white shadow-xs"
                  : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <Building2 className="h-3.5 w-3.5" />
              <span>{t.ai.schoolTabLabel}</span>
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={scopeTab === "personal"}
            onClick={() => setScopeTab("personal")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
              scopeTab === "personal"
                ? "bg-[var(--role-primary)] text-white shadow-xs"
                : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            }`}
          >
            <UserCog className="h-3.5 w-3.5" />
            <span>{t.ai.personalTabLabel}</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
        {scopeTab === "school" && canManageSchoolSettings ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/50 px-3.5 py-2.5 text-xs text-[var(--ink-secondary)]">
              <p className="min-w-0 flex-1 leading-relaxed">{t.ai.schoolTabDesc}</p>
              {schoolView && (
                <span className="shrink-0 rounded-full border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-primary)]">
                  {effectiveSourceLabel}
                </span>
              )}
            </div>

            {schoolLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--ink-muted)]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>{t.brand.engineCheckingPill}</span>
              </div>
            ) : schoolForbidden ? (
              <div className="rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-4 py-3 text-xs text-[var(--tone-warning-ink)]">
                {t.ai.schoolReadOnlyNotice}
              </div>
            ) : (
              <>
                {/* Provider Selection */}
                <div>
                  <p className="mb-2 text-xs font-semibold tracking-wide text-[var(--ink-muted)] uppercase">
                    {t.ai.providerSelectLabel}
                  </p>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {externalProviderCards.map((provider) => {
                      const extId = provider.id as ExternalAIProviderId;
                      const isSelected = schoolDraft.provider === extId;
                      const isSavedActive =
                        schoolView?.isEnabled && schoolView.hasApiKey && schoolView.provider === extId;

                      return (
                        <button
                          key={provider.id}
                          type="button"
                          onClick={() => handleSelectSchoolProvider(extId)}
                          className={`flex items-start justify-between gap-3 rounded-xl border p-3.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                            isSelected
                              ? "border-[var(--role-primary)] bg-[var(--role-soft)]/70 ring-1 ring-[var(--role-primary)]/20"
                              : "border-[var(--surface-border)] bg-[var(--surface-card)] hover:border-[var(--role-border)] hover:bg-[var(--surface-hover)]/60"
                          }`}
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-semibold text-[var(--ink-primary)]">
                                {provider.name}
                              </span>
                              {isSavedActive && (
                                <span className="rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-success-ink)]">
                                  {t.ai.activeBadge}
                                </span>
                              )}
                            </div>
                            <p className="truncate font-mono text-[11px] text-[var(--ink-muted)]">
                              {isSelected ? schoolDraft.model : provider.model}
                            </p>
                          </div>
                          {isSelected && (
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--role-primary)]" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* School Config Form */}
                <div className="space-y-4 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/45 p-4">
                  {/* Model Presets + Model Input */}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor={modelPresetId}
                        className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]"
                      >
                        {t.ai.modelPresetLabel}
                      </label>
                      <select
                        id={modelPresetId}
                        value={
                          schoolPresets.some((p) => p.id === schoolDraft.model)
                            ? schoolDraft.model
                            : "__custom__"
                        }
                        onChange={(e) => {
                          if (e.target.value !== "__custom__") {
                            updateSchoolField("model", e.target.value);
                          }
                        }}
                        className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                      >
                        {schoolPresets.map((preset) => (
                          <option key={preset.id} value={preset.id}>
                            {preset.label}
                          </option>
                        ))}
                        <option value="__custom__">{t.ai.modelPresetCustom}</option>
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor={modelInputId}
                        className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]"
                      >
                        {t.ai.modelInputLabel}
                      </label>
                      <input
                        id={modelInputId}
                        type="text"
                        value={schoolDraft.model}
                        onChange={(e) => updateSchoolField("model", e.target.value)}
                        placeholder={DEFAULT_PROVIDER_MODELS[schoolDraft.provider]}
                        className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 py-2 font-mono text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                      />
                    </div>
                  </div>

                  {/* API Key Input + Masked Hint */}
                  <div>
                    <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor={apiKeyInputId}
                        className="text-xs font-medium text-[var(--ink-secondary)]"
                      >
                        {t.ai.apiKeyLabel}
                      </label>
                      {schoolView?.hasApiKey && schoolView.keyHint && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--tone-success-ink)]">
                          <KeyRound className="h-3 w-3" />
                          <span>
                            {t.ai.schoolKeyConfiguredHint}: {schoolView.keyHint}
                          </span>
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        id={apiKeyInputId}
                        type={schoolShowKey ? "text" : "password"}
                        autoComplete="off"
                        value={schoolDraft.apiKey}
                        onChange={(e) => updateSchoolField("apiKey", e.target.value)}
                        placeholder={
                          schoolView?.hasApiKey
                            ? t.ai.schoolKeyPlaceholderExisting
                            : t.ai.schoolKeyPlaceholderNew
                        }
                        className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 py-2 font-mono text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                      />
                      <button
                        type="button"
                        onClick={() => setSchoolShowKey((v) => !v)}
                        title={schoolShowKey ? t.ai.hideKey : t.ai.showKey}
                        aria-label={schoolShowKey ? t.ai.hideKey : t.ai.showKey}
                        className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-2 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                      >
                        {schoolShowKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    {requiresApiKeyForSchoolEndpointChange(schoolView, schoolDraft) && (
                      <p
                        role="alert"
                        data-testid="school-endpoint-api-key-required-hint"
                        className="mt-1 text-xs font-medium text-[var(--tone-warning-ink)]"
                      >
                        {t.ai.schoolEndpointChangeRequiresApiKey}
                      </p>
                    )}
                  </div>

                  {/* Base URL */}
                  <div>
                    <label
                      htmlFor={baseUrlInputId}
                      className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]"
                    >
                      {t.ai.baseUrlLabel}
                      {schoolDraft.provider === "custom" && (
                        <span className="ml-1 text-[var(--tone-danger-ink)]">*</span>
                      )}
                    </label>
                    <input
                      id={baseUrlInputId}
                      type="url"
                      aria-invalid={Boolean(schoolBaseUrlError)}
                      value={schoolDraft.baseUrl}
                      onChange={(e) => updateSchoolField("baseUrl", e.target.value)}
                      placeholder={t.ai.baseUrlPlaceholder}
                      className={`w-full rounded-xl border bg-[var(--surface-input)] px-3.5 py-2 font-mono text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)] ${
                        schoolBaseUrlError
                          ? "border-[var(--tone-danger-border)]"
                          : "border-[var(--surface-border)] focus:border-[var(--surface-border-focus)]"
                      }`}
                    />
                    {schoolBaseUrlError ? (
                      <p role="alert" className="mt-1 text-xs font-medium text-[var(--tone-danger-ink)]">
                        {schoolBaseUrlError}
                      </p>
                    ) : (
                      <p className="mt-1 text-[11px] text-[var(--ink-muted)]">{t.ai.baseUrlOptionalHint}</p>
                    )}
                  </div>

                  {/* Enable School Config Switch */}
                  <label
                    htmlFor={enabledSwitchId}
                    className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3.5 py-2.5"
                  >
                    <input
                      id={enabledSwitchId}
                      type="checkbox"
                      checked={schoolDraft.isEnabled}
                      onChange={(e) => updateSchoolField("isEnabled", e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-[var(--surface-border)] accent-[var(--role-primary)]"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold text-[var(--ink-primary)]">
                        {t.ai.schoolEnabledLabel}
                      </span>
                      <span className="block text-[11px] text-[var(--ink-muted)]">
                        {t.ai.schoolEnabledDesc}
                      </span>
                    </span>
                  </label>

                  {/* Test Connection + Last Tested Status */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      disabled={schoolTesting || schoolSaving}
                      onClick={() => void handleTestSchoolConnection()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--role-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      {schoolTesting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <PlugZap className="h-3.5 w-3.5" />
                      )}
                      <span>{schoolTesting ? t.ai.testingConnection : t.ai.testConnection}</span>
                    </button>

                    {schoolView?.lastTestStatus && (
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                          schoolView.lastTestStatus === "ok"
                            ? "text-[var(--tone-success-ink)]"
                            : "text-[var(--tone-danger-ink)]"
                        }`}
                      >
                        <ShieldCheck className="h-3.5 w-3.5" />
                        <span>
                          {schoolView.lastTestStatus === "ok" ? t.ai.lastTestOk : t.ai.lastTestFailed}
                        </span>
                      </span>
                    )}
                  </div>

                  {schoolTestResult && (
                    <div
                      className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                        schoolTestResult.ok
                          ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                          : "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                      }`}
                    >
                      {schoolTestResult.ok ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                      ) : (
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="font-semibold tabular-nums">
                          {schoolTestResult.ok
                            ? `${t.ai.testSuccess} (${schoolTestResult.model} · ${schoolTestResult.latencyMs}ms)`
                            : t.ai.testFailed}
                        </p>
                        {schoolTestResult.error && (
                          <p className="mt-0.5 break-words">{schoolTestResult.error}</p>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {schoolError && (
                  <p role="alert" className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--tone-danger-ink)]">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{schoolError}</span>
                  </p>
                )}

                {schoolNotice && (
                  <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--tone-success-ink)]">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>{schoolNotice}</span>
                  </p>
                )}
              </>
            )}
          </div>
        ) : (
          /* ==================== 个人浏览器临时覆盖视图 ==================== */
          <div className="space-y-4">
            <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/45 px-3.5 py-2.5 text-xs text-[var(--ink-secondary)]">
              {t.ai.personalTabDesc}
            </div>

            <div>
              <p className="mb-2.5 text-xs font-semibold tracking-wide text-[var(--ink-muted)] uppercase">
                {t.ai.providerSelectLabel}
              </p>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {providersList.map((provider) => {
                  const isSelected = selectedId === provider.id;
                  const browserReady = isBrowserConfigured(provider.id, draft);
                  const effectiveConfigured = provider.configured || browserReady;
                  const displayModel =
                    provider.id !== "mock" && draft.providers[provider.id]?.model.trim()
                      ? draft.providers[provider.id].model.trim()
                      : provider.model;

                  return (
                    <button
                      key={provider.id}
                      type="button"
                      onClick={() => {
                        setDraft((prev) => ({ ...prev, activeProvider: provider.id }));
                        setShowKey(false);
                        setTestResult(null);
                        setSavedNotice(false);
                        setBaseUrlError(null);
                      }}
                      className={`flex items-start justify-between gap-3 rounded-xl border p-3.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                        isSelected
                          ? "border-[var(--role-primary)] bg-[var(--role-soft)]/70 ring-1 ring-[var(--role-primary)]/20"
                          : "border-[var(--surface-border)] bg-[var(--surface-card)] hover:border-[var(--role-border)] hover:bg-[var(--surface-hover)]/60"
                      }`}
                    >
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold text-[var(--ink-primary)]">
                            {provider.name}
                          </span>
                          {isSelected && (
                            <span className="rounded-full bg-[var(--role-primary)] px-2 py-0.5 text-[10px] font-semibold text-white">
                              {t.ai.activeBadge}
                            </span>
                          )}
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                              browserReady
                                ? "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]"
                                : effectiveConfigured
                                  ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                                  : "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                            }`}
                          >
                            {browserReady
                              ? t.ai.browserConfiguredBadge
                              : effectiveConfigured
                                ? t.ai.configuredBadge
                                : t.ai.unconfiguredBadge}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-[var(--ink-muted)]">
                          <span className="inline-flex items-center gap-1 truncate">
                            <Cpu className="h-3 w-3 shrink-0" />
                            <code className="truncate font-mono text-[var(--ink-secondary)]">
                              {displayModel}
                            </code>
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Cloud className="h-3 w-3 shrink-0" />
                            {modeLabel(provider.mode)}
                          </span>
                        </div>
                      </div>
                      {isSelected && (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--role-primary)]" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedId !== "mock" && (
              <div className="space-y-4 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/45 p-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.ai.modelPresetLabel}
                    </label>
                    <select
                      value={
                        personalPresets.some((p) => p.id === currentConfig.model)
                          ? currentConfig.model
                          : "__custom__"
                      }
                      onChange={(e) => {
                        if (e.target.value !== "__custom__") {
                          updateField("model", e.target.value);
                        }
                      }}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    >
                      {personalPresets.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.label}
                        </option>
                      ))}
                      <option value="__custom__">{t.ai.modelPresetCustom}</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor={modelInputId}
                      className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]"
                    >
                      {t.ai.modelInputLabel}
                    </label>
                    <input
                      id={modelInputId}
                      type="text"
                      value={currentConfig.model}
                      onChange={(e) => updateField("model", e.target.value)}
                      placeholder={DEFAULT_PROVIDER_MODELS[selectedId]}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 py-2 font-mono text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                  </div>
                </div>

                {isExternal && (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor={apiKeyInputId}
                        className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]"
                      >
                        {t.ai.apiKeyLabel}
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          id={apiKeyInputId}
                          type={showKey ? "text" : "password"}
                          autoComplete="off"
                          value={currentConfig.apiKey}
                          onChange={(e) => updateField("apiKey", e.target.value)}
                          placeholder={t.ai.apiKeyPlaceholder}
                          className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 py-2 font-mono text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowKey((v) => !v)}
                          title={showKey ? t.ai.hideKey : t.ai.showKey}
                          aria-label={showKey ? t.ai.hideKey : t.ai.showKey}
                          className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-2 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        >
                          {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                        {currentConfig.apiKey && (
                          <button
                            type="button"
                            onClick={() => updateField("apiKey", "")}
                            title={t.ai.clearKey}
                            aria-label={t.ai.clearKey}
                            className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-2 text-[var(--tone-danger-ink)] transition hover:border-[var(--tone-danger-border)] hover:bg-[var(--tone-danger-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor={baseUrlInputId}
                        className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]"
                      >
                        {t.ai.baseUrlLabel}
                        {selectedId === "custom" && (
                          <span className="ml-1 text-[var(--tone-danger-ink)]">*</span>
                        )}
                      </label>
                      <input
                        id={baseUrlInputId}
                        type="url"
                        aria-invalid={Boolean(baseUrlError)}
                        value={currentConfig.baseUrl}
                        onChange={(e) => updateField("baseUrl", e.target.value)}
                        placeholder={t.ai.baseUrlPlaceholder}
                        className={`w-full rounded-xl border bg-[var(--surface-input)] px-3.5 py-2 font-mono text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)] ${
                          baseUrlError
                            ? "border-[var(--tone-danger-border)]"
                            : "border-[var(--surface-border)] focus:border-[var(--surface-border-focus)]"
                        }`}
                      />
                      {baseUrlError && (
                        <p role="alert" className="mt-1 text-xs font-medium text-[var(--tone-danger-ink)]">
                          {baseUrlError}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    disabled={testing}
                    onClick={() => void handleTestConnection()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--role-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    {testing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <PlugZap className="h-3.5 w-3.5" />
                    )}
                    <span>{testing ? t.ai.testingConnection : t.ai.testConnection}</span>
                  </button>

                  <p className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                    <ShieldCheck className="h-3.5 w-3.5 text-[var(--tone-success-ink)]" />
                    <span>{t.ai.securityNote}</span>
                  </p>
                </div>

                {testResult && (
                  <div
                    className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                      testResult.ok
                        ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                        : "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                    }`}
                  >
                    {testResult.ok ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    ) : (
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <p className="font-semibold tabular-nums">
                        {testResult.ok
                          ? `${t.ai.testSuccess} (${testResult.model} · ${testResult.latencyMs}ms)`
                          : t.ai.testFailed}
                      </p>
                      {testResult.error && <p className="mt-0.5 break-words">{testResult.error}</p>}
                    </div>
                  </div>
                )}
              </div>
            )}

            {savedNotice && (
              <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--tone-success-ink)]">
                <CheckCircle2 className="h-4 w-4" />
                {t.ai.settingsSaved}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-border)] px-6 py-4">
        {scopeTab === "school" && canManageSchoolSettings ? (
          <>
            <button
              type="button"
              disabled={schoolForbidden || schoolSaving || !schoolView?.configured}
              onClick={() => void handleClearSchoolConfig()}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-[var(--tone-danger-ink)] transition hover:bg-[var(--tone-danger-bg)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{t.ai.schoolClearBtn}</span>
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                {t.ai.close}
              </button>
              {!schoolForbidden && (
                <button
                  type="button"
                  disabled={schoolSaving || schoolLoading}
                  onClick={() => void handleSaveSchool()}
                  className="k12-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white transition disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  {schoolSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{schoolSaving ? t.ai.schoolSavingBtn : t.ai.schoolSaveBtn}</span>
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => void handleResetPersonal()}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{t.ai.resetDefaults}</span>
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                {t.ai.close}
              </button>
              <button
                type="button"
                onClick={handleSavePersonal}
                className="k12-btn-primary rounded-xl px-4 py-2 text-xs font-semibold text-white transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                {t.ai.saveSettings}
              </button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
