import type { AIProviderId, ClientAIProviderConfig, ClientAISettings } from "../../shared/types";

const STORAGE_KEY = "trieduos_ai_settings_v1";

const VALID_PROVIDERS: ReadonlySet<AIProviderId> = new Set([
  "openai",
  "gemini",
  "anthropic",
  "custom",
  "mock",
]);

export const DEFAULT_PROVIDER_MODELS: Record<Exclude<AIProviderId, "mock">, string> = {
  openai: "gpt-4o-mini",
  gemini: "gemini-2.0-flash",
  anthropic: "claude-3-5-sonnet-latest",
  custom: "gpt-4o-mini",
};

export function createDefaultAISettings(): ClientAISettings {
  return {
    activeProvider: "openai",
    providers: {
      openai: { apiKey: "", model: DEFAULT_PROVIDER_MODELS.openai, baseUrl: "" },
      gemini: { apiKey: "", model: DEFAULT_PROVIDER_MODELS.gemini, baseUrl: "" },
      anthropic: { apiKey: "", model: DEFAULT_PROVIDER_MODELS.anthropic, baseUrl: "" },
      custom: { apiKey: "", model: DEFAULT_PROVIDER_MODELS.custom, baseUrl: "" },
    },
  };
}

export function loadClientAISettings(): ClientAISettings {
  const defaults = createDefaultAISettings();
  if (typeof window === "undefined") return defaults;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<ClientAISettings>;
    const providers = { ...defaults.providers };
    if (parsed.providers && typeof parsed.providers === "object") {
      for (const key of Object.keys(defaults.providers) as Array<Exclude<AIProviderId, "mock">>) {
        const entry = parsed.providers[key];
        if (entry && typeof entry === "object") {
          providers[key] = {
            apiKey: typeof entry.apiKey === "string" ? entry.apiKey : "",
            model:
              typeof entry.model === "string" && entry.model.trim()
                ? entry.model
                : defaults.providers[key].model,
            baseUrl: typeof entry.baseUrl === "string" ? entry.baseUrl : "",
          };
        }
      }
    }
    const activeProvider =
      parsed.activeProvider && VALID_PROVIDERS.has(parsed.activeProvider)
        ? parsed.activeProvider
        : defaults.activeProvider;
    return { activeProvider, providers };
  } catch {
    return defaults;
  }
}

export function saveClientAISettings(settings: ClientAISettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export function isBrowserConfigured(
  providerId: AIProviderId,
  settings: ClientAISettings,
): boolean {
  if (providerId === "mock") return false;
  const cfg = settings.providers[providerId];
  if (!cfg) return false;
  if (providerId === "custom") {
    return Boolean(cfg.baseUrl.trim());
  }
  return Boolean(cfg.apiKey.trim());
}

export function getActiveProviderRequestConfig(
  settings: ClientAISettings,
): { provider: AIProviderId; model?: string; apiKey?: string; baseUrl?: string } {
  const provider = settings.activeProvider;
  if (provider === "mock") {
    return { provider };
  }
  const cfg: ClientAIProviderConfig | undefined = settings.providers[provider];
  if (!cfg) return { provider };
  return {
    provider,
    model: cfg.model.trim() || undefined,
    apiKey: cfg.apiKey.trim() || undefined,
    baseUrl: cfg.baseUrl.trim() || undefined,
  };
}
