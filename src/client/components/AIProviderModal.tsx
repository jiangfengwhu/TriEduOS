import { CheckCircle2, Cloud, Cpu, Sparkles, X } from "lucide-react";
import type { AIProviderId, AIProvidersResponse } from "../../shared/types";
import { useI18n } from "../i18n/context";

interface AIProviderModalProps {
  open: boolean;
  onClose: () => void;
  providersData: AIProvidersResponse | null;
  selectedProvider: AIProviderId;
  onSelectProvider: (provider: AIProviderId) => void;
}

export function AIProviderModal({
  open,
  onClose,
  providersData,
  selectedProvider,
  onSelectProvider,
}: AIProviderModalProps) {
  const { t } = useI18n();

  if (!open) return null;

  const modeLabel = (mode: "cloud-binding" | "external-api" | "local-fallback") => {
    if (mode === "cloud-binding") return t.ai.modeCloud;
    if (mode === "external-api") return t.ai.modeExternal;
    return t.ai.modeFallback;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={t.ai.modalTitle}
    >
      <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-100 px-6 py-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-slate-900">{t.ai.modalTitle}</h2>
              <p className="mt-0.5 text-sm text-slate-500">{t.ai.modalSubtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
            aria-label={t.ai.close}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="max-h-[65vh] space-y-3 overflow-y-auto px-6 py-5">
          <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
            {t.ai.providerSelectLabel}
          </p>
          {(providersData?.providers ?? []).map((provider) => {
            const isSelected = selectedProvider === provider.id;
            return (
              <button
                key={provider.id}
                type="button"
                onClick={() => onSelectProvider(provider.id)}
                className={`flex w-full items-start justify-between gap-4 rounded-xl border p-4 text-left transition ${
                  isSelected
                    ? "border-indigo-500 bg-indigo-50/50 ring-2 ring-indigo-500/20"
                    : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70"
                }`}
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900">{provider.name}</span>
                    {provider.isDefault && (
                      <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-medium text-indigo-700">
                        {t.ai.defaultBadge}
                      </span>
                    )}
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                        provider.configured
                          ? "bg-emerald-100 text-emerald-700"
                          : "bg-amber-100 text-amber-700"
                      }`}
                    >
                      {provider.configured ? t.ai.configuredBadge : t.ai.unconfiguredBadge}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1">
                      <Cpu className="h-3.5 w-3.5" />
                      {t.ai.modelLabel}: <code className="font-mono text-slate-700">{provider.model}</code>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Cloud className="h-3.5 w-3.5" />
                      {modeLabel(provider.mode)}
                    </span>
                  </div>
                </div>
                {isSelected && <CheckCircle2 className="h-5 w-5 shrink-0 text-indigo-600" />}
              </button>
            );
          })}
        </div>

        <div className="flex justify-end border-t border-slate-100 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800"
          >
            {t.ai.close}
          </button>
        </div>
      </div>
    </div>
  );
}
