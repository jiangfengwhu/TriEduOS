import { createAbortError, isAbortError, isAbortLikeError } from "../abort";
import { reportClientError } from "../errorReporter";
import {
  PIPER_CACHE_NAME,
  PIPER_XIAOYA_CONFIG_PATH,
  PIPER_XIAOYA_MODEL_PATH,
  PIPER_XIAOYA_VOICE_ID,
  buildPiperAssetUrls,
} from "./config";
import type { PiperModelCacheStatus, PiperModelProgress } from "./types";

const CANONICAL_CACHE_ORIGIN = "https://trieduos-piper-cache.local";
export const DEFAULT_PIPER_SOURCE_CONNECT_TIMEOUT_MS = 10_000;

function buildCanonicalCacheKey(relativePath: string): string {
  return `${CANONICAL_CACHE_ORIGIN}/${relativePath.replace(/^\/+/, "")}`;
}

function getCacheStorage(): CacheStorage | null {
  if (typeof caches === "undefined") return null;
  try {
    return caches;
  } catch {
    return null;
  }
}

export interface FetchPiperAssetOptions {
  asset: "config" | "model";
  customBaseUrl?: string;
  signal?: AbortSignal;
  connectTimeoutMs?: number;
  onProgress?: (progress: PiperModelProgress) => void;
  fetchImpl?: typeof fetch;
  cacheStorage?: CacheStorage | null;
}

async function readResponseWithProgress(
  response: Response,
  asset: "config" | "model",
  onProgress?: (progress: PiperModelProgress) => void,
  signal?: AbortSignal,
  onFirstByte?: () => void,
): Promise<Uint8Array> {
  const contentLengthHeader = response.headers.get("content-length");
  const total = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : 0;
  const safeTotal = Number.isFinite(total) && total > 0 ? total : 0;

  if (!response.body || typeof response.body.getReader !== "function") {
    const buf = new Uint8Array(await response.arrayBuffer());
    onFirstByte?.();
    if (signal?.aborted) {
      throw createAbortError("Download aborted");
    }
    onProgress?.({
      loaded: buf.byteLength,
      total: safeTotal || buf.byteLength,
      percent: 100,
      asset,
      fromCache: false,
    });
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  let lastReportedPercent = -1;
  let firstByteSeen = false;

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw createAbortError("Download aborted");
      }
      const { done, value } = await reader.read();
      if (!firstByteSeen) {
        firstByteSeen = true;
        onFirstByte?.();
      }
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        loaded += value.byteLength;
        const percent = safeTotal > 0 ? Math.min(100, Math.round((loaded / safeTotal) * 100)) : null;
        if (percent === null || percent !== lastReportedPercent) {
          lastReportedPercent = percent ?? -1;
          onProgress?.({
            loaded,
            total: safeTotal,
            percent,
            asset,
            fromCache: false,
          });
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  onProgress?.({
    loaded,
    total: safeTotal || loaded,
    percent: 100,
    asset,
    fromCache: false,
  });

  return merged;
}

/**
 * Fetch a Piper model/config asset with persistent Cache API caching,
 * streaming progress callbacks, and automatic HuggingFace -> mirror fallback.
 */
export async function fetchPiperAssetWithCache(
  relativePath: string,
  options: FetchPiperAssetOptions,
): Promise<Uint8Array> {
  const {
    asset,
    customBaseUrl,
    signal,
    connectTimeoutMs = DEFAULT_PIPER_SOURCE_CONNECT_TIMEOUT_MS,
    onProgress,
    fetchImpl = globalThis.fetch,
    cacheStorage = getCacheStorage(),
  } = options;

  const cacheKey = buildCanonicalCacheKey(relativePath);

  // 1) Try local persistent cache first
  if (cacheStorage) {
    try {
      const cache = await cacheStorage.open(PIPER_CACHE_NAME);
      const cached = await cache.match(cacheKey);
      if (cached && cached.ok) {
        const bytes = new Uint8Array(await cached.arrayBuffer());
        if (bytes.byteLength > 0) {
          onProgress?.({
            loaded: bytes.byteLength,
            total: bytes.byteLength,
            percent: 100,
            asset,
            fromCache: true,
          });
          return bytes;
        }
      }
    } catch (err) {
      // Cache API may be unavailable or restricted; continue to network fetch
      reportClientError({
        error: err,
        errorType: "PiperCacheError",
        message: err instanceof Error ? err.message : "Piper model cache read failed",
        metadata: {
          scope: "piper-tts",
          stage: "cache-read",
          asset,
          fallback: "network",
        },
      });
    }
  }

  // 2) Download from candidate URLs (custom -> official HF -> hf-mirror)
  const urls = buildPiperAssetUrls(relativePath, customBaseUrl);
  let lastError: unknown = null;

  for (const url of urls) {
    if (signal?.aborted) {
      throw createAbortError("Download aborted");
    }

    const attemptController = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => {
      attemptController.abort();
    };
    signal?.addEventListener("abort", onExternalAbort, { once: true });

    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    const clearConnectTimer = () => {
      if (connectTimer !== null) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
    };
    if (Number.isFinite(connectTimeoutMs) && connectTimeoutMs > 0) {
      connectTimer = setTimeout(() => {
        timedOut = true;
        attemptController.abort();
      }, connectTimeoutMs);
    }

    try {
      const response = await fetchImpl(url, {
        mode: "cors",
        credentials: "omit",
        signal: attemptController.signal,
      });
      if (!response.ok) {
        clearConnectTimer();
        await response.body?.cancel().catch(() => undefined);
        lastError = new Error(`HTTP ${response.status} fetching ${url}`);
        continue;
      }

      const bytes = await readResponseWithProgress(
        response,
        asset,
        onProgress,
        attemptController.signal,
        clearConnectTimer,
      );
      clearConnectTimer();
      if (signal?.aborted) {
        throw createAbortError("Download aborted");
      }
      if (bytes.byteLength === 0) {
        lastError = new Error(`Empty response body from ${url}`);
        continue;
      }

      // Persist in Cache API for instant offline/subsequent loads
      if (cacheStorage) {
        try {
          const cache = await cacheStorage.open(PIPER_CACHE_NAME);
          const contentType =
            asset === "config" ? "application/json" : "application/octet-stream";
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          await cache.put(
            cacheKey,
            new Response(copy.buffer, {
              status: 200,
              headers: {
                "Content-Type": contentType,
                "Content-Length": String(copy.byteLength),
              },
            }),
          );
        } catch (err) {
          // Ignore quota or Cache API write errors; synthesis still succeeds in-memory
          reportClientError({
            error: err,
            errorType: "PiperCacheError",
            message: err instanceof Error ? err.message : "Piper model cache write failed",
            metadata: {
              scope: "piper-tts",
              stage: "cache-write",
              asset,
              fallback: "in-memory",
            },
          });
        }
      }

      return bytes;
    } catch (err) {
      clearConnectTimer();
      if (signal?.aborted) {
        throw createAbortError("Download aborted");
      }
      if (timedOut) {
        lastError = new Error(`Timeout (${connectTimeoutMs}ms) fetching ${url}`);
        continue;
      }
      if (isAbortError(err)) {
        throw err;
      }
      lastError = err;
    } finally {
      clearConnectTimer();
      signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  const finalError =
    lastError instanceof Error
      ? lastError
      : new Error(`Failed to fetch Piper asset: ${relativePath}`);
  if (!isAbortLikeError(finalError)) {
    reportClientError({
      error: finalError,
      errorType: "PiperModelFetchError",
      message: finalError.message,
      metadata: {
        scope: "piper-tts",
        stage: "model-download",
        asset,
        fallback: "browser-speech",
      },
    });
  }
  throw finalError;
}

export async function getCachedPiperModelStatus(
  cacheStorage: CacheStorage | null = getCacheStorage(),
): Promise<PiperModelCacheStatus> {
  if (!cacheStorage) {
    return {
      cached: false,
      sizeBytes: 0,
      voiceId: PIPER_XIAOYA_VOICE_ID,
    };
  }
  try {
    const cache = await cacheStorage.open(PIPER_CACHE_NAME);
    const [modelRes, configRes] = await Promise.all([
      cache.match(buildCanonicalCacheKey(PIPER_XIAOYA_MODEL_PATH)),
      cache.match(buildCanonicalCacheKey(PIPER_XIAOYA_CONFIG_PATH)),
    ]);

    if (!modelRes || !configRes) {
      return {
        cached: false,
        sizeBytes: 0,
        voiceId: PIPER_XIAOYA_VOICE_ID,
      };
    }

    const resolveSize = async (res: Response): Promise<number> => {
      const headerLen = res.headers.get("content-length");
      const parsed = headerLen ? Number.parseInt(headerLen, 10) : NaN;
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
      const buf = await res.clone().arrayBuffer();
      return buf.byteLength;
    };

    const [modelSize, configSize] = await Promise.all([
      resolveSize(modelRes),
      resolveSize(configRes),
    ]);

    return {
      cached: modelSize > 0 && configSize > 0,
      sizeBytes: modelSize + configSize,
      voiceId: PIPER_XIAOYA_VOICE_ID,
    };
  } catch (err) {
    reportClientError({
      error: err,
      errorType: "PiperCacheError",
      message: err instanceof Error ? err.message : "Piper model cache status failed",
      metadata: {
        scope: "piper-tts",
        stage: "cache-status",
        fallback: "uncached",
      },
    });
    return {
      cached: false,
      sizeBytes: 0,
      voiceId: PIPER_XIAOYA_VOICE_ID,
    };
  }
}

export async function clearCachedPiperModel(
  cacheStorage: CacheStorage | null = getCacheStorage(),
): Promise<boolean> {
  if (!cacheStorage) return false;
  try {
    return await cacheStorage.delete(PIPER_CACHE_NAME);
  } catch (err) {
    reportClientError({
      error: err,
      errorType: "PiperCacheError",
      message: err instanceof Error ? err.message : "Piper model cache clear failed",
      metadata: {
        scope: "piper-tts",
        stage: "cache-clear",
        fallback: "ignore",
      },
    });
    return false;
  }
}
