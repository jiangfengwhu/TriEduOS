import type { Locale } from "../../../shared/types";
import type {
  TinyAsrLanguageModelKey,
  TinyAsrRuntimeConfig,
  TinyAsrWasmCapabilities,
} from "./types";

export const DEFAULT_TINYASR_MODEL_BASE_URL =
  "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models";

export const DEFAULT_TINYASR_MODEL_MIRROR_BASE_URLS = [
  "https://hf-mirror.com/TelegramMessenger/TinyASR/resolve/main/models",
] as const;

export const DEFAULT_TINYASR_WASM_BASE_URL =
  "https://dkaraush.github.io/tinyasr/web";

export const DEFAULT_TINYASR_WASM_MIRROR_BASE_URLS = [
  "https://hf-mirror.com/TelegramMessenger/TinyASR/resolve/main/web",
  "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/web",
] as const;

export const DEFAULT_TINYASR_SOURCE_CONNECT_TIMEOUT_MS = 10_000;

export const TINYASR_CACHE_VERSION = "v1";

export const TINYASR_MODEL_MANIFEST = {
  zh: {
    file: "zh.tzf.gz",
    expectedBytes: 39_000_000, // ~37.2 MB
  },
  en: {
    file: "en-ru-uk.tzf.gz",
    expectedBytes: 35_000_000, // ~33.4 MB
  },
  vad: {
    file: "silero_vad.onnx.gz",
    expectedBytes: 2_000_000, // ~1.9 MB
  },
  wasmRelaxed: {
    file: "tinyasr-relaxed.wasm" as const,
    expectedBytes: 902_000, // ~881 KB
  },
  wasmSimd: {
    file: "tinyasr.wasm" as const,
    expectedBytes: 907_000, // ~886 KB
  },
} as const;

/**
 * 最小合法 WASM SIMD128 探测模块（包含 v128.const / i8x16.splat）。
 */
const WASM_SIMD128_PROBE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
  0x03, 0x02, 0x01, 0x00,
  0x0a, 0x0a, 0x01, 0x08, 0x00, 0x41, 0x00, 0xfd, 0x0f, 0xfd, 0x62, 0x0b,
]);

/**
 * 最小合法 WASM Relaxed SIMD 探测模块（包含 i8x16.relaxed_swizzle = 0xfd 0x100）。
 */
const WASM_RELAXED_SIMD_PROBE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
  0x03, 0x02, 0x01, 0x00,
  0x0a, 0x2b, 0x01, 0x29, 0x00,
  0xfd, 0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0xfd, 0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0xfd, 0x80, 0x02, 0x0b,
]);

export function detectTinyAsrWasmCapabilities(): TinyAsrWasmCapabilities {
  let simd128 = false;
  let relaxedSimd = false;
  if (typeof WebAssembly !== "undefined" && typeof WebAssembly.validate === "function") {
    try {
      simd128 = WebAssembly.validate(WASM_SIMD128_PROBE);
    } catch {
      simd128 = false;
    }
    try {
      relaxedSimd = simd128 && WebAssembly.validate(WASM_RELAXED_SIMD_PROBE);
    } catch {
      relaxedSimd = false;
    }
  }
  const threads =
    typeof globalThis !== "undefined" &&
    Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated) &&
    typeof SharedArrayBuffer !== "undefined";

  return {
    simd128,
    relaxedSimd,
    threads,
    selectedWasmFile: relaxedSimd
      ? TINYASR_MODEL_MANIFEST.wasmRelaxed.file
      : TINYASR_MODEL_MANIFEST.wasmSimd.file,
  };
}

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function dedupeBaseUrls(candidates: readonly (string | undefined)[]): string[] {
  const result: string[] = [];
  for (const raw of candidates) {
    const cleaned = raw?.trim();
    if (!cleaned) continue;
    const normalized = trimTrailingSlash(cleaned);
    if (normalized && !result.includes(normalized)) {
      result.push(normalized);
    }
  }
  return result;
}

interface TinyAsrWindowOverrides {
  __TRIEDUOS_TINYASR_BASE_URL__?: string;
  __TRIEDUOS_TINYASR_WASM_BASE_URL__?: string;
}

export function resolveTinyAsrRuntimeConfig(
  overrides?: Partial<TinyAsrRuntimeConfig>,
): TinyAsrRuntimeConfig {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  const win =
    typeof window !== "undefined" ? (window as unknown as TinyAsrWindowOverrides) : undefined;

  const modelBaseRaw =
    overrides?.modelBaseUrl?.trim() ||
    win?.__TRIEDUOS_TINYASR_BASE_URL__?.trim() ||
    env?.VITE_TINYASR_BASE_URL?.trim() ||
    DEFAULT_TINYASR_MODEL_BASE_URL;

  const wasmBaseRaw =
    overrides?.wasmBaseUrl?.trim() ||
    win?.__TRIEDUOS_TINYASR_WASM_BASE_URL__?.trim() ||
    env?.VITE_TINYASR_WASM_BASE_URL?.trim() ||
    DEFAULT_TINYASR_WASM_BASE_URL;

  const modelBaseUrl = trimTrailingSlash(modelBaseRaw);
  const wasmBaseUrl = trimTrailingSlash(wasmBaseRaw);
  const modelFallbackBaseUrls = dedupeBaseUrls(
    overrides?.modelFallbackBaseUrls ?? [
      DEFAULT_TINYASR_MODEL_BASE_URL,
      ...DEFAULT_TINYASR_MODEL_MIRROR_BASE_URLS,
    ],
  ).filter((url) => url !== modelBaseUrl);

  const wasmFallbackBaseUrls = dedupeBaseUrls(
    overrides?.wasmFallbackBaseUrls ?? [
      DEFAULT_TINYASR_WASM_BASE_URL,
      ...DEFAULT_TINYASR_WASM_MIRROR_BASE_URLS,
    ],
  ).filter((url) => url !== wasmBaseUrl);

  return {
    modelBaseUrl,
    wasmBaseUrl,
    cacheVersion: overrides?.cacheVersion?.trim() || TINYASR_CACHE_VERSION,
    modelFallbackBaseUrls,
    wasmFallbackBaseUrls,
    sourceConnectTimeoutMs:
      typeof overrides?.sourceConnectTimeoutMs === "number" &&
      Number.isFinite(overrides.sourceConnectTimeoutMs) &&
      overrides.sourceConnectTimeoutMs > 0
        ? overrides.sourceConnectTimeoutMs
        : DEFAULT_TINYASR_SOURCE_CONNECT_TIMEOUT_MS,
  };
}

export function resolveTinyAsrModelKey(locale: Locale = "zh-CN"): TinyAsrLanguageModelKey {
  return locale === "en" ? "en" : "zh";
}

export function buildTinyAsrAssetUrls(
  locale: Locale,
  config: TinyAsrRuntimeConfig = resolveTinyAsrRuntimeConfig(),
  capabilities: TinyAsrWasmCapabilities = detectTinyAsrWasmCapabilities(),
) {
  const modelKey = resolveTinyAsrModelKey(locale);
  const modelSpec = TINYASR_MODEL_MANIFEST[modelKey];
  const vadSpec = TINYASR_MODEL_MANIFEST.vad;
  const wasmSpec =
    capabilities.selectedWasmFile === "tinyasr-relaxed.wasm"
      ? TINYASR_MODEL_MANIFEST.wasmRelaxed
      : TINYASR_MODEL_MANIFEST.wasmSimd;
  const modelBases = dedupeBaseUrls([
    config.modelBaseUrl,
    ...(config.modelFallbackBaseUrls ?? [
      DEFAULT_TINYASR_MODEL_BASE_URL,
      ...DEFAULT_TINYASR_MODEL_MIRROR_BASE_URLS,
    ]),
  ]);
  const wasmBases = dedupeBaseUrls([
    config.wasmBaseUrl,
    ...(config.wasmFallbackBaseUrls ?? [
      DEFAULT_TINYASR_WASM_BASE_URL,
      ...DEFAULT_TINYASR_WASM_MIRROR_BASE_URLS,
    ]),
  ]);
  const modelUrls = modelBases.map((base) => `${base}/${modelSpec.file}`);
  const vadUrls = modelBases.map((base) => `${base}/${vadSpec.file}`);
  const wasmUrls = wasmBases.map((base) => `${base}/${wasmSpec.file}`);

  return {
    modelKey,
    modelFile: modelSpec.file,
    vadFile: vadSpec.file,
    wasmFile: wasmSpec.file,
    modelUrl: modelUrls[0],
    vadUrl: vadUrls[0],
    wasmUrl: wasmUrls[0],
    modelUrls,
    vadUrls,
    wasmUrls,
    sourceConnectTimeoutMs:
      typeof config.sourceConnectTimeoutMs === "number" &&
      Number.isFinite(config.sourceConnectTimeoutMs) &&
      config.sourceConnectTimeoutMs > 0
        ? config.sourceConnectTimeoutMs
        : DEFAULT_TINYASR_SOURCE_CONNECT_TIMEOUT_MS,
    modelCacheKey: `${config.cacheVersion}/${modelSpec.file}`,
    vadCacheKey: `${config.cacheVersion}/${vadSpec.file}`,
    wasmCacheKey: `${config.cacheVersion}/${wasmSpec.file}`,
    expectedModelBytes: modelSpec.expectedBytes,
    expectedVadBytes: vadSpec.expectedBytes,
    expectedWasmBytes: wasmSpec.expectedBytes,
  };
}
