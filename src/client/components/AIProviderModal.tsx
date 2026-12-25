import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Cpu,
  Eye,
  EyeOff,
  Loader2,
  PlugZap,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import type {
  AIProviderId,
  AIProvidersResponse,
  AITestConnectionResponse,
  ClientAISettings,
} from "../../shared/types";
import { useI18n } from "../i18n/context";
import {
  createDefaultAISettings,
  DEFAULT_PROVIDER_MODELS,
  isBrowserConfigured,
} from "../lib/ai-settings";
import { testAIConnection } from "../lib/api";
import { useConfirm } from "./ui/ConfirmDialog";
import { Dialog } from "./ui/Dialog";

interface AIProviderModalProps {
  open: boolean;
  onClose: () => void;
  providersData: AIProvidersResponse | null;
  aiSettings: ClientAISettings;
  onSaveSettings: (next: ClientAISettings) => void;
}

const EXTERNAL_PROVIDERS: ReadonlyArray<Exclude<AIProviderId, "mock">> = [
  "openai",
  "gemini",
  "anthropic",
  "custom",
];

export function AIProviderModal({
  open,
  onClose,
  providersData,
  aiSettings,
  onSaveSettings,
}: AIProviderModalProps) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const titleId = useId();
  const modelInputId = useId();
  const apiKeyInputId = useId();
  const baseUrlInputId = useId();

  const [draft, setDraft] = useState<ClientAISettings>(aiSettings);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AITestConnectionResponse | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [baseUrlError, setBaseUrlError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(aiSettings);
      setShowKey(false);
      setTestResult(null);
      setSavedNotice(false);
      setBaseUrlError(null);
    }
  }, [open, aiSettings]);

  if (!open) return null;

  const selectedId = draft.activeProvider;
  const isExternal = EXTERNAL_PROVIDERS.includes(
    selectedId as Exclude<AIProviderId, "mock">,
  );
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

  const modeLabel = (mode: "external-api" | "local-fallback") => {
    if (mode === "external-api") return t.ai.modeExternal;
    return t.ai.modeFallback;
  };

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
    if (selectedId !== "custom") {
      setBaseUrlError(null);
      return true;
    }
    const raw = draft.providers.custom.baseUrl.trim();
    if (!raw) {
      setBaseUrlError(t.ai.customBaseUrlRequired);
      return false;
    }
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        setBaseUrlError(t.ai.customBaseUrlInvalid);
        return false;
      }
    } catch {
      setBaseUrlError(t.ai.customBaseUrlInvalid);
      return false;
    }
    setBaseUrlError(null);
    return true;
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

  function handleSave() {
    if (!validateCustomBaseUrl()) return;
    onSaveSettings(draft);
    setSavedNotice(true);
  }

  async function handleReset() {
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

  return (
    <Dialog
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      maxWidthClassName="max-w-3xl"
    >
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

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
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
                          <code className="truncate font-mono text-[var(--ink-secondary)]">{displayModel}</code>
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Cloud className="h-3 w-3 shrink-0" />
                          {modeLabel(provider.mode)}
                        </span>
                      </div>
                    </div>
                    {isSelected && <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--role-primary)]" />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Configuration Form for Selected Provider */}
          {selectedId !== "mock" && (
            <div className="space-y-4 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/45 p-4">
              <div className="grid gap-4 sm:grid-cols-2">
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
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 py-2 font-mono text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                  />
                </div>

                {isExternal && (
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
                        className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 py-2 font-mono text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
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
                )}
              </div>

              {isExternal && (
                <div>
                  <label
                    htmlFor={baseUrlInputId}
                    className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]"
                  >
                    {t.ai.baseUrlLabel}
                    {selectedId === "custom" && <span className="ml-1 text-[var(--tone-danger-ink)]">*</span>}
                  </label>
                  <input
                    id={baseUrlInputId}
                    type="url"
                    aria-invalid={Boolean(baseUrlError)}
                    value={currentConfig.baseUrl}
                    onChange={(e) => updateField("baseUrl", e.target.value)}
                    placeholder={t.ai.baseUrlPlaceholder}
                    className={`w-full rounded-xl border bg-[var(--surface-input)] px-3.5 py-2 font-mono text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 ${
                      baseUrlError
                        ? "border-[var(--tone-danger-border)]"
                        : "border-[var(--surface-border)] focus:border-[var(--role-primary)]"
                    }`}
                  />
                  {baseUrlError ? (
                    <p role="alert" className="mt-1 text-xs font-medium text-[var(--tone-danger-ink)]">
                      {baseUrlError}
                    </p>
                  ) : (
                    <p className="mt-1 text-[11px] text-[var(--ink-muted)]">{t.ai.baseUrlOptionalHint}</p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => void handleTestConnection()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--role-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)] disabled:opacity-60"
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

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-border)] px-6 py-4">
          <button
            type="button"
            onClick={() => void handleReset()}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{t.ai.resetDefaults}</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            >
              {t.ai.close}
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="k12-btn-primary rounded-xl px-4 py-2 text-xs font-semibold text-white transition"
            >
              {t.ai.saveSettings}
            </button>
          </div>
        </div>
      </Dialog>
  );
}
