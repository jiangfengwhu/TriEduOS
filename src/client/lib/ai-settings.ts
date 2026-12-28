import type { AIProviderId, ClientAIProviderConfig, ClientAISettings } from "../../shared/types";

const STORAGE_KEY = "trieduos_ai_settings_v1";
const memoryAISettingsStore = new Map<string, string>();

export function buildAISettingsStorageKey(userId?: string | null): string {
  const normalized = userId?.trim();
  return normalized ? `${STORAGE_KEY}:${normalized}` : STORAGE_KEY;
}

function resolveSessionStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function resolveLocalStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function cleanupLegacyLocalStorageAISettings(scopedKey: string): void {
  const localStore = resolveLocalStorage();
  if (!localStore) return;
  try {
    localStore.removeItem(STORAGE_KEY);
    if (scopedKey !== STORAGE_KEY) {
      localStore.removeItem(scopedKey);
    }
  } catch {
    // Ignore storage access errors in restricted/incognito environments
  }
}

/**
 * Clears in-memory fallback AI settings (for a specific userId or all users).
 */
export function clearMemoryAISettings(userId?: string | null): void {
  const normalized = userId?.trim();
  if (normalized) {
    memoryAISettingsStore.delete(buildAISettingsStorageKey(normalized));
    return;
  }
  memoryAISettingsStore.clear();
}

const VALID_PROVIDERS: ReadonlySet<AIProviderId> = new Set([
  "openai",
  "gemini",
  "anthropic",
  "custom",
  "mock",
]);

export const DEFAULT_PROVIDER_MODELS: Record<Exclude<AIProviderId, "mock">, string> = {
  openai: "gpt-4o-mini",
  gemini: "gemini-2.5-flash",
  anthropic: "claude-3-5-sonnet-latest",
  custom: "deepseek-chat",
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

export function loadClientAISettings(userId?: string | null): ClientAISettings {
  const defaults = createDefaultAISettings();
  if (typeof window === "undefined") return defaults;

  const normalizedUserId = userId?.trim();
  if (!normalizedUserId) {
    // Never fall back to reading a shared un-scoped storage key so multi-account
    // sessions on the same browser cannot leak BYOK secrets across users.
    cleanupLegacyLocalStorageAISettings(STORAGE_KEY);
    return defaults;
  }

  const scopedKey = buildAISettingsStorageKey(normalizedUserId);
  // Always purge legacy plaintext BYOK API keys from localStorage so secrets never linger on disk.
  cleanupLegacyLocalStorageAISettings(scopedKey);

  let raw: string | null = null;
  const sessionStore = resolveSessionStorage();
  if (sessionStore) {
    try {
      raw = sessionStore.getItem(scopedKey);
    } catch {
      raw = null;
    }
  }
  if (!raw) {
    raw = memoryAISettingsStore.get(scopedKey) ?? null;
  }
  if (!raw) return defaults;

  try {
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

export function saveClientAISettings(settings: ClientAISettings, userId?: string | null): void {
  if (typeof window === "undefined") return;
  const scopedKey = buildAISettingsStorageKey(userId);
  cleanupLegacyLocalStorageAISettings(scopedKey);

  const serialized = JSON.stringify(settings);
  const sessionStore = resolveSessionStorage();
  if (sessionStore) {
    try {
      sessionStore.setItem(scopedKey, serialized);
      memoryAISettingsStore.delete(scopedKey);
      return;
    } catch {
      // Restricted / incognito / quota error -> fall back to in-memory map
    }
  }
  memoryAISettingsStore.set(scopedKey, serialized);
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
