import { createAbortError, isAbortError } from "../abort";
import { getCachedBuffer, putCachedBuffer } from "./cache";
import { DEFAULT_TINYASR_SOURCE_CONNECT_TIMEOUT_MS } from "./config";
import type {
  TinyAsrErrorCode,
  TinyAsrLanguageModelKey,
  TinyAsrLoadProgress,
  TinyAsrWorkerInMessage,
  TinyAsrWorkerInitPayload,
  TinyAsrWorkerOutMessage,
} from "./types";

export interface TinyAsrWasmExports {
  memory: WebAssembly.Memory;
  tinyasr_alloc: (size: number) => number;
  tinyasr_dealloc: (ptr: number, size: number) => void;
  tinyasr_clock: () => number;
  tinyasr_load: (
    modelPtr: number,
    modelLen: number,
    vadPtr: number,
    vadLen: number,
    errPtr: number,
    errCap: number,
  ) => number;
  tinyasr_session_new: (
    modelHandle: number,
    langPtr: number,
    clock: number,
    beam: number,
    flags: number,
    errPtr: number,
    errCap: number,
  ) => number;
  tinyasr_session_push: (
    sessionPtr: number,
    pcmPtr: number,
    pcmLen: number,
  ) => number;
  tinyasr_session_finish: (sessionPtr: number) => number;
  tinyasr_session_free: (sessionPtr: number) => void;
}

export interface TinyAsrWord {
  text: string;
  join?: boolean;
}

export type TinyAsrEvent =
  | { type: "commit"; words?: TinyAsrWord[] }
  | { type: "replace"; words?: TinyAsrWord[] }
  | { type: "partial"; open?: TinyAsrWord[]; tail?: TinyAsrWord[] };

const LOAD_ERR_BUF_SIZE = 256;
const SESSION_ERR_BUF_SIZE = 512;
const DEFAULT_BEAM_WIDTH = 1;
const textDecoder = new TextDecoder("utf-8");
const textEncoder = new TextEncoder();

export function readCString(memory: WebAssembly.Memory, ptr: number): string {
  if (!ptr) return "";
  const bytes = new Uint8Array(memory.buffer);
  const start = ptr >>> 0;
  if (start >= bytes.length) return "";
  let end = start;
  while (end < bytes.length && bytes[end] !== 0) {
    end += 1;
  }
  return textDecoder.decode(bytes.subarray(start, end));
}

export function joinTinyAsrWords(words: readonly TinyAsrWord[]): string {
  let out = "";
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (!w || typeof w.text !== "string") continue;
    if (w.text === "\n" || w.text === "\n\n") {
      out += w.text;
    } else {
      out += i > 0 && !w.join ? ` ${w.text}` : w.text;
    }
  }
  return out.trim();
}

export function resolveTinyAsrSessionLang(modelKey: TinyAsrLanguageModelKey): "zh-Hans" | "en" {
  return modelKey === "en" ? "en" : "zh-Hans";
}

export async function decompressGzip(compressed: ArrayBuffer): Promise<Uint8Array> {
  const raw = new Uint8Array(compressed);
  if (raw.byteLength < 2 || raw[0] !== 0x1f || raw[1] !== 0x8b) {
    return raw;
  }
  if (typeof DecompressionStream !== "undefined") {
    const stream = new Blob([compressed])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    const decompressedBuffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(decompressedBuffer);
  }
  const fflate = await import("fflate");
  return fflate.gunzipSync(raw);
}

async function fetchWithProgress(
  urls: readonly string[],
  cacheKey: string,
  fileLabel: string,
  expectedBytes: number,
  onProgress: (loadedBytes: number, totalBytes: number, fromCache: boolean) => void,
  signal?: AbortSignal,
  connectTimeoutMs: number = DEFAULT_TINYASR_SOURCE_CONNECT_TIMEOUT_MS,
): Promise<ArrayBuffer> {
  if (signal?.aborted) {
    throw createAbortError(`Download aborted for ${fileLabel}`);
  }

  const cached = await getCachedBuffer(cacheKey);
  if (signal?.aborted) {
    throw createAbortError(`Download aborted for ${fileLabel}`);
  }
  if (cached && cached.byteLength > 0) {
    onProgress(cached.byteLength, cached.byteLength, true);
    return cached;
  }

  const candidateUrls = urls.filter((u) => typeof u === "string" && u.trim().length > 0);
  let lastError: unknown = null;

  for (const url of candidateUrls) {
    if (signal?.aborted) {
      throw createAbortError(`Download aborted for ${fileLabel}`);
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
      const response = await fetch(url, {
        mode: "cors",
        credentials: "omit",
        signal: attemptController.signal,
      });
      if (!response.ok) {
        clearConnectTimer();
        await response.body?.cancel().catch(() => {});
        lastError = new Error(`HTTP ${response.status} while downloading ${fileLabel} from ${url}`);
        continue;
      }

      const headerTotal = Number(response.headers.get("content-length") ?? "0");
      const totalBytes =
        Number.isFinite(headerTotal) && headerTotal > 0 ? headerTotal : expectedBytes;

      if (!response.body) {
        const buf = await response.arrayBuffer();
        clearConnectTimer();
        if (signal?.aborted) {
          throw createAbortError(`Download aborted for ${fileLabel}`);
        }
        if (buf.byteLength === 0) {
          lastError = new Error(`Empty response body while downloading ${fileLabel} from ${url}`);
          continue;
        }
        onProgress(buf.byteLength, Math.max(totalBytes, buf.byteLength), false);
        await putCachedBuffer(cacheKey, buf);
        return buf;
      }

      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let loadedBytes = 0;

      try {
        while (true) {
          if (signal?.aborted) {
            await reader.cancel().catch(() => {});
            throw createAbortError(`Download aborted for ${fileLabel}`);
          }
          const { done, value } = await reader.read();
          clearConnectTimer();
          if (done) break;
          if (value && value.byteLength > 0) {
            chunks.push(value);
            loadedBytes += value.byteLength;
            onProgress(loadedBytes, Math.max(totalBytes, loadedBytes), false);
          }
        }
      } finally {
        reader.releaseLock();
      }

      if (signal?.aborted) {
        throw createAbortError(`Download aborted for ${fileLabel}`);
      }
      if (loadedBytes === 0) {
        lastError = new Error(`Empty response body while downloading ${fileLabel} from ${url}`);
        continue;
      }

      const merged = new Uint8Array(loadedBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }

      const buffer = merged.buffer;
      if (signal?.aborted) {
        throw createAbortError(`Download aborted for ${fileLabel}`);
      }
      await putCachedBuffer(cacheKey, buffer);
      return buffer;
    } catch (err) {
      clearConnectTimer();
      if (signal?.aborted) {
        throw createAbortError(`Download aborted for ${fileLabel}`);
      }
      if (timedOut) {
        lastError = new Error(
          `Timeout (${connectTimeoutMs}ms) while downloading ${fileLabel} from ${url}`,
        );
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

  throw lastError instanceof Error
    ? lastError
    : new Error(`Failed to download ${fileLabel}`);
}

export function createTinyAsrWorkerRuntime(
  postMessageOut: (message: TinyAsrWorkerOutMessage) => void,
) {
  let wasmExports: TinyAsrWasmExports | null = null;
  let loadedModelKey: TinyAsrLanguageModelKey | null = null;
  let modelHandle = 0;
  let activeSessionPtr = 0;
  let activeDownloadController: AbortController | null = null;
  let committedWords: TinyAsrWord[] = [];
  let openWords: TinyAsrWord[] = [];
  let tailWords: TinyAsrWord[] = [];
  let lastPartialText = "";

  function abortActiveDownload(): void {
    if (activeDownloadController) {
      activeDownloadController.abort();
      activeDownloadController = null;
    }
  }

  function postProgress(progress: TinyAsrLoadProgress): void {
    postMessageOut({ type: "progress", progress });
  }

  function postError(code: TinyAsrErrorCode, message: string, requestId?: number): void {
    postMessageOut({ type: "error", requestId, code, message });
  }

  function resetTranscriptState(): void {
    committedWords = [];
    openWords = [];
    tailWords = [];
    lastPartialText = "";
  }

  function releaseActiveSession(): void {
    if (wasmExports && activeSessionPtr !== 0) {
      try {
        wasmExports.tinyasr_session_free(activeSessionPtr);
      } catch {
        // 忽略重复释放
      }
    }
    activeSessionPtr = 0;
    resetTranscriptState();
  }

  function applyEventsFromJsonPtr(exports: TinyAsrWasmExports, jsonPtr: number): void {
    if (!jsonPtr) return;
    const rawJson = readCString(exports.memory, jsonPtr).trim();
    if (!rawJson) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return;
    }

    const events: TinyAsrEvent[] = Array.isArray(parsed)
      ? (parsed as TinyAsrEvent[])
      : parsed && typeof parsed === "object"
        ? [parsed as TinyAsrEvent]
        : [];

    for (const ev of events) {
      if (!ev || typeof ev !== "object") continue;
      if (ev.type === "commit") {
        if (Array.isArray(ev.words)) {
          committedWords.push(...ev.words);
        }
        openWords = [];
        tailWords = [];
      } else if (ev.type === "replace") {
        committedWords = Array.isArray(ev.words) ? [...ev.words] : [];
        openWords = [];
        tailWords = [];
      } else if (ev.type === "partial") {
        openWords = Array.isArray(ev.open) ? [...ev.open] : [];
        tailWords = Array.isArray(ev.tail) ? [...ev.tail] : [];
      }
    }
  }

  function currentCombinedText(): string {
    return joinTinyAsrWords([...committedWords, ...openWords, ...tailWords]);
  }

  async function handleInit(payload: TinyAsrWorkerInitPayload): Promise<void> {
    if (wasmExports && loadedModelKey === payload.modelKey && modelHandle !== 0) {
      postProgress({
        stage: "ready",
        loadedBytes: 1,
        totalBytes: 1,
        percent: 100,
        fromCache: true,
      });
      postMessageOut({
        type: "ready",
        requestId: payload.requestId,
        modelKey: payload.modelKey,
        wasmFile: payload.wasmCacheKey,
      });
      return;
    }

    const totalExpected =
      payload.expectedWasmBytes + payload.expectedVadBytes + payload.expectedModelBytes;
    let wasmLoaded = 0;
    let vadLoaded = 0;
    let modelLoaded = 0;

    const reportAggregate = (
      stage: TinyAsrLoadProgress["stage"],
      file: string,
      fromCache: boolean,
    ) => {
      const loadedBytes = wasmLoaded + vadLoaded + modelLoaded;
      const totalBytes = Math.max(totalExpected, loadedBytes, 1);
      const percent = Math.min(96, Math.round((loadedBytes / totalBytes) * 90));
      postProgress({
        stage,
        file,
        loadedBytes,
        totalBytes,
        percent,
        fromCache,
      });
    };

    postProgress({
      stage: "checking_cache",
      loadedBytes: 0,
      totalBytes: totalExpected,
      percent: 2,
    });

    abortActiveDownload();
    const downloadController = new AbortController();
    activeDownloadController = downloadController;
    const downloadSignal = downloadController.signal;
    const connectTimeoutMs =
      typeof payload.sourceConnectTimeoutMs === "number" &&
      Number.isFinite(payload.sourceConnectTimeoutMs) &&
      payload.sourceConnectTimeoutMs > 0
        ? payload.sourceConnectTimeoutMs
        : DEFAULT_TINYASR_SOURCE_CONNECT_TIMEOUT_MS;

    const wasmCandidates =
      payload.wasmUrls && payload.wasmUrls.length > 0 ? payload.wasmUrls : [payload.wasmUrl];
    const vadCandidates =
      payload.vadUrls && payload.vadUrls.length > 0 ? payload.vadUrls : [payload.vadUrl];
    const modelCandidates =
      payload.modelUrls && payload.modelUrls.length > 0 ? payload.modelUrls : [payload.modelUrl];

    let wasmBytes: ArrayBuffer;
    let vadCompressed: ArrayBuffer;
    let modelCompressed: ArrayBuffer;

    try {
      wasmBytes = await fetchWithProgress(
        wasmCandidates,
        payload.wasmCacheKey,
        "tinyasr.wasm",
        payload.expectedWasmBytes,
        (loaded, _total, fromCache) => {
          wasmLoaded = loaded;
          reportAggregate("downloading", "tinyasr.wasm", fromCache);
        },
        downloadSignal,
        connectTimeoutMs,
      );

      vadCompressed = await fetchWithProgress(
        vadCandidates,
        payload.vadCacheKey,
        "silero_vad.onnx.gz",
        payload.expectedVadBytes,
        (loaded, _total, fromCache) => {
          vadLoaded = loaded;
          reportAggregate("downloading", "silero_vad.onnx.gz", fromCache);
        },
        downloadSignal,
        connectTimeoutMs,
      );

      modelCompressed = await fetchWithProgress(
        modelCandidates,
        payload.modelCacheKey,
        `${payload.modelKey}.tzf.gz`,
        payload.expectedModelBytes,
        (loaded, _total, fromCache) => {
          modelLoaded = loaded;
          reportAggregate("downloading", `${payload.modelKey}.tzf.gz`, fromCache);
        },
        downloadSignal,
        connectTimeoutMs,
      );
    } catch (err) {
      if (downloadSignal.aborted || isAbortError(err)) {
        return;
      }
      postError(
        "model-download-failed",
        err instanceof Error ? err.message : "Failed to download TinyASR model assets",
        payload.requestId,
      );
      return;
    } finally {
      if (activeDownloadController === downloadController) {
        activeDownloadController = null;
      }
    }

    if (downloadSignal.aborted) {
      return;
    }

    postProgress({
      stage: "decompressing",
      file: `${payload.modelKey}.tzf.gz`,
      loadedBytes: totalExpected,
      totalBytes: totalExpected,
      percent: 93,
    });

    let vadRaw: Uint8Array;
    let modelRaw: Uint8Array;
    try {
      [vadRaw, modelRaw] = await Promise.all([
        decompressGzip(vadCompressed),
        decompressGzip(modelCompressed),
      ]);
    } catch (err) {
      if (downloadSignal.aborted) {
        return;
      }
      postError(
        "worker-init-failed",
        err instanceof Error ? err.message : "Failed to decompress TinyASR model",
        payload.requestId,
      );
      return;
    }

    if (downloadSignal.aborted) {
      return;
    }

    postProgress({
      stage: "initializing",
      file: "tinyasr.wasm",
      loadedBytes: totalExpected,
      totalBytes: totalExpected,
      percent: 97,
    });

    try {
      const imports: WebAssembly.Imports = {
        env: {
          now: () => performance.now() / 1000,
        },
      };

      const instantiated = await WebAssembly.instantiate(wasmBytes, imports);
      const exports = instantiated.instance.exports as unknown as TinyAsrWasmExports;

      if (
        !exports.memory ||
        typeof exports.tinyasr_alloc !== "function" ||
        typeof exports.tinyasr_dealloc !== "function" ||
        typeof exports.tinyasr_clock !== "function" ||
        typeof exports.tinyasr_load !== "function" ||
        typeof exports.tinyasr_session_new !== "function" ||
        typeof exports.tinyasr_session_push !== "function" ||
        typeof exports.tinyasr_session_finish !== "function" ||
        typeof exports.tinyasr_session_free !== "function"
      ) {
        throw new Error("TinyASR WASM binary is missing required exported functions");
      }

      releaseActiveSession();

      const modelPtr = exports.tinyasr_alloc(modelRaw.byteLength);
      new Uint8Array(exports.memory.buffer, modelPtr >>> 0, modelRaw.byteLength).set(modelRaw);

      const vadPtr = exports.tinyasr_alloc(vadRaw.byteLength);
      new Uint8Array(exports.memory.buffer, vadPtr >>> 0, vadRaw.byteLength).set(vadRaw);

      const errPtr = exports.tinyasr_alloc(LOAD_ERR_BUF_SIZE);
      new Uint8Array(exports.memory.buffer)[errPtr >>> 0] = 0;

      let loadedHandle = 0;
      let loadErr = "";
      try {
        loadedHandle = exports.tinyasr_load(
          modelPtr,
          modelRaw.byteLength,
          vadPtr,
          vadRaw.byteLength,
          errPtr,
          LOAD_ERR_BUF_SIZE,
        );
        if (loadedHandle === 0) {
          loadErr = readCString(exports.memory, errPtr).trim();
        }
      } finally {
        exports.tinyasr_dealloc(modelPtr, modelRaw.byteLength);
        exports.tinyasr_dealloc(vadPtr, vadRaw.byteLength);
        exports.tinyasr_dealloc(errPtr, LOAD_ERR_BUF_SIZE);
      }

      if (loadedHandle === 0) {
        throw new Error(loadErr || "tinyasr_load failed (returned 0)");
      }

      wasmExports = exports;
      modelHandle = loadedHandle;
      loadedModelKey = payload.modelKey;

      postProgress({
        stage: "ready",
        loadedBytes: totalExpected,
        totalBytes: totalExpected,
        percent: 100,
      });
      postMessageOut({
        type: "ready",
        requestId: payload.requestId,
        modelKey: payload.modelKey,
        wasmFile: payload.wasmCacheKey,
      });
    } catch (err) {
      postError(
        "worker-init-failed",
        err instanceof Error ? err.message : "Failed to initialize TinyASR WASM",
        payload.requestId,
      );
    }
  }

  function handleStart(requestId: number): void {
    if (!wasmExports || modelHandle === 0) {
      postError("worker-init-failed", "TinyASR WASM is not initialized", requestId);
      return;
    }
    try {
      releaseActiveSession();

      const lang = resolveTinyAsrSessionLang(loadedModelKey ?? "zh");
      const langBytes = textEncoder.encode(`${lang}\0`);
      const langPtr = wasmExports.tinyasr_alloc(langBytes.byteLength);
      new Uint8Array(wasmExports.memory.buffer, langPtr >>> 0, langBytes.byteLength).set(langBytes);

      const errPtr = wasmExports.tinyasr_alloc(SESSION_ERR_BUF_SIZE);
      new Uint8Array(wasmExports.memory.buffer)[errPtr >>> 0] = 0;

      let sessionPtr = 0;
      let sessionErr = "";
      try {
        sessionPtr = wasmExports.tinyasr_session_new(
          modelHandle,
          langPtr,
          wasmExports.tinyasr_clock(),
          DEFAULT_BEAM_WIDTH,
          0,
          errPtr,
          SESSION_ERR_BUF_SIZE,
        );
        if (sessionPtr === 0) {
          sessionErr = readCString(wasmExports.memory, errPtr).trim();
        }
      } finally {
        wasmExports.tinyasr_dealloc(langPtr, langBytes.byteLength);
        wasmExports.tinyasr_dealloc(errPtr, SESSION_ERR_BUF_SIZE);
      }

      if (sessionPtr === 0) {
        throw new Error(sessionErr || "tinyasr_session_new failed (returned 0)");
      }

      activeSessionPtr = sessionPtr;
      resetTranscriptState();
      postMessageOut({ type: "started", requestId });
    } catch (err) {
      postError(
        "recognition-failed",
        err instanceof Error ? err.message : "Failed to start TinyASR session",
        requestId,
      );
    }
  }

  function handlePush(pcm: Float32Array): void {
    if (!wasmExports || activeSessionPtr === 0 || pcm.length === 0) return;

    const byteLen = pcm.byteLength;
    const pcmPtr = wasmExports.tinyasr_alloc(byteLen);
    try {
      new Float32Array(wasmExports.memory.buffer, pcmPtr >>> 0, pcm.length).set(pcm);
      const jsonPtr = wasmExports.tinyasr_session_push(activeSessionPtr, pcmPtr, pcm.length);
      applyEventsFromJsonPtr(wasmExports, jsonPtr);
      const text = currentCombinedText();
      if (text && text !== lastPartialText) {
        lastPartialText = text;
        postMessageOut({ type: "partial", text });
      }
    } catch (err) {
      postError(
        "recognition-failed",
        err instanceof Error ? err.message : "TinyASR push failed",
      );
    } finally {
      wasmExports.tinyasr_dealloc(pcmPtr, byteLen);
    }
  }

  function handleFinish(requestId: number): void {
    if (!wasmExports || activeSessionPtr === 0) {
      postMessageOut({ type: "finished", requestId, text: "" });
      return;
    }
    try {
      const jsonPtr = wasmExports.tinyasr_session_finish(activeSessionPtr);
      applyEventsFromJsonPtr(wasmExports, jsonPtr);
      const text = currentCombinedText() || lastPartialText;
      releaseActiveSession();
      if (text) {
        postMessageOut({ type: "final", text });
      }
      postMessageOut({ type: "finished", requestId, text });
    } catch (err) {
      releaseActiveSession();
      postError(
        "recognition-failed",
        err instanceof Error ? err.message : "TinyASR finish failed",
        requestId,
      );
    }
  }

  async function handleMessage(msg: TinyAsrWorkerInMessage): Promise<void> {
    if (!msg || typeof msg !== "object") return;
    switch (msg.type) {
      case "init":
        await handleInit(msg);
        break;
      case "start":
        handleStart(msg.requestId);
        break;
      case "push":
        handlePush(msg.pcm);
        break;
      case "finish":
        handleFinish(msg.requestId);
        break;
      case "cancel":
        abortActiveDownload();
        releaseActiveSession();
        break;
      case "dispose":
        abortActiveDownload();
        releaseActiveSession();
        wasmExports = null;
        loadedModelKey = null;
        modelHandle = 0;
        break;
    }
  }

  return { handleMessage };
}

if (typeof self !== "undefined" && typeof self.postMessage === "function") {
  const runtime = createTinyAsrWorkerRuntime((message) => {
    self.postMessage(message);
  });
  self.onmessage = (event: MessageEvent<TinyAsrWorkerInMessage>) => {
    void runtime.handleMessage(event.data);
  };
}
