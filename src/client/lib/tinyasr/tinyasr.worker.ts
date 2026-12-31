import { getCachedBuffer, putCachedBuffer } from "./cache";
import type {
  TinyAsrErrorCode,
  TinyAsrLanguageModelKey,
  TinyAsrLoadProgress,
  TinyAsrWorkerInMessage,
  TinyAsrWorkerInitPayload,
  TinyAsrWorkerOutMessage,
} from "./types";

interface TinyAsrWasmExports {
  memory: WebAssembly.Memory;
  tinyasr_alloc: (size: number) => number;
  tinyasr_dealloc: (ptr: number, size: number) => void;
  tinyasr_clock?: () => number;
  tinyasr_load: (
    modelPtr: number,
    modelLen: number,
    vadPtr: number,
    vadLen: number,
  ) => number;
  tinyasr_session_new: (engineHandle?: number) => number;
  tinyasr_session_push: (
    sessionPtr: number,
    pcmPtr: number,
    pcmLen: number,
    outPtr?: number,
    outCap?: number,
  ) => number;
  tinyasr_session_finish: (
    sessionPtr: number,
    outPtr?: number,
    outCap?: number,
  ) => number;
  tinyasr_session_free: (sessionPtr: number) => void;
}

const OUTPUT_BUFFER_CAPACITY = 64 * 1024;
const textDecoder = new TextDecoder("utf-8");

let wasmExports: TinyAsrWasmExports | null = null;
let loadedModelKey: TinyAsrLanguageModelKey | null = null;
let engineHandle = 0;
let activeSessionPtr = 0;
let outputScratchPtr = 0;
let lastPartialText = "";

function postMessageOut(message: TinyAsrWorkerOutMessage): void {
  self.postMessage(message);
}

function postProgress(progress: TinyAsrLoadProgress): void {
  postMessageOut({ type: "progress", progress });
}

function postError(code: TinyAsrErrorCode, message: string, requestId?: number): void {
  postMessageOut({ type: "error", requestId, code, message });
}

async function decompressGzip(compressed: ArrayBuffer): Promise<Uint8Array> {
  if (typeof DecompressionStream !== "undefined") {
    const stream = new Blob([compressed])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    const decompressedBuffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(decompressedBuffer);
  }
  const fflate = await import("fflate");
  return fflate.gunzipSync(new Uint8Array(compressed));
}

async function fetchWithProgress(
  url: string,
  cacheKey: string,
  fileLabel: string,
  expectedBytes: number,
  onProgress: (loadedBytes: number, totalBytes: number, fromCache: boolean) => void,
): Promise<ArrayBuffer> {
  const cached = await getCachedBuffer(cacheKey);
  if (cached && cached.byteLength > 0) {
    onProgress(cached.byteLength, cached.byteLength, true);
    return cached;
  }

  const response = await fetch(url, { mode: "cors", credentials: "omit" });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} while downloading ${fileLabel}`);
  }

  const headerTotal = Number(response.headers.get("content-length") ?? "0");
  const totalBytes = Number.isFinite(headerTotal) && headerTotal > 0 ? headerTotal : expectedBytes;

  if (!response.body) {
    const buf = await response.arrayBuffer();
    onProgress(buf.byteLength, Math.max(totalBytes, buf.byteLength), false);
    await putCachedBuffer(cacheKey, buf);
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loadedBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      loadedBytes += value.byteLength;
      onProgress(loadedBytes, Math.max(totalBytes, loadedBytes), false);
    }
  }

  const merged = new Uint8Array(loadedBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const buffer = merged.buffer;
  await putCachedBuffer(cacheKey, buffer);
  return buffer;
}

function readUtf8FromWasm(exports: TinyAsrWasmExports, ptr: number, len: number): string {
  if (ptr <= 0 || len <= 0) return "";
  const bytes = new Uint8Array(exports.memory.buffer, ptr, len);
  const nullIndex = bytes.indexOf(0);
  const slice = nullIndex >= 0 ? bytes.subarray(0, nullIndex) : bytes;
  return textDecoder.decode(slice).trim();
}

function ensureOutputScratch(exports: TinyAsrWasmExports): number {
  if (outputScratchPtr > 0) return outputScratchPtr;
  outputScratchPtr = exports.tinyasr_alloc(OUTPUT_BUFFER_CAPACITY);
  return outputScratchPtr;
}

function releaseActiveSession(): void {
  if (wasmExports && activeSessionPtr > 0) {
    try {
      wasmExports.tinyasr_session_free(activeSessionPtr);
    } catch {
      // 忽略重复释放
    }
  }
  activeSessionPtr = 0;
  lastPartialText = "";
}

async function handleInit(payload: TinyAsrWorkerInitPayload): Promise<void> {
  if (wasmExports && loadedModelKey === payload.modelKey && engineHandle >= 0) {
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

  let wasmBytes: ArrayBuffer;
  let vadCompressed: ArrayBuffer;
  let modelCompressed: ArrayBuffer;

  try {
    wasmBytes = await fetchWithProgress(
      payload.wasmUrl,
      payload.wasmCacheKey,
      "tinyasr.wasm",
      payload.expectedWasmBytes,
      (loaded, _total, fromCache) => {
        wasmLoaded = loaded;
        reportAggregate("downloading", "tinyasr.wasm", fromCache);
      },
    );

    vadCompressed = await fetchWithProgress(
      payload.vadUrl,
      payload.vadCacheKey,
      "silero_vad.onnx.gz",
      payload.expectedVadBytes,
      (loaded, _total, fromCache) => {
        vadLoaded = loaded;
        reportAggregate("downloading", "silero_vad.onnx.gz", fromCache);
      },
    );

    modelCompressed = await fetchWithProgress(
      payload.modelUrl,
      payload.modelCacheKey,
      `${payload.modelKey}.tzf.gz`,
      payload.expectedModelBytes,
      (loaded, _total, fromCache) => {
        modelLoaded = loaded;
        reportAggregate("downloading", `${payload.modelKey}.tzf.gz`, fromCache);
      },
    );
  } catch (err) {
    postError(
      "model-download-failed",
      err instanceof Error ? err.message : "Failed to download TinyASR model assets",
      payload.requestId,
    );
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
    postError(
      "worker-init-failed",
      err instanceof Error ? err.message : "Failed to decompress TinyASR model",
      payload.requestId,
    );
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
        tinyasr_clock: () => Math.floor(performance.now()),
        abort: () => {
          throw new Error("TinyASR WASM aborted");
        },
      },
      wasi_snapshot_preview1: {
        fd_write: () => 0,
        fd_close: () => 0,
        fd_seek: () => 0,
        proc_exit: () => {},
        clock_time_get: () => 0,
        random_get: (ptr: number, len: number) => {
          if (wasmExports?.memory) {
            const view = new Uint8Array(wasmExports.memory.buffer, ptr, len);
            crypto.getRandomValues(view);
          }
          return 0;
        },
      },
    };

    const instantiated = await WebAssembly.instantiate(wasmBytes, imports);
    const exports = instantiated.instance.exports as unknown as TinyAsrWasmExports;

    if (
      typeof exports.tinyasr_alloc !== "function" ||
      typeof exports.tinyasr_dealloc !== "function" ||
      typeof exports.tinyasr_load !== "function" ||
      typeof exports.tinyasr_session_new !== "function" ||
      typeof exports.tinyasr_session_push !== "function" ||
      typeof exports.tinyasr_session_finish !== "function" ||
      typeof exports.tinyasr_session_free !== "function"
    ) {
      throw new Error("TinyASR WASM binary is missing required exported functions");
    }

    releaseActiveSession();
    if (wasmExports && outputScratchPtr > 0) {
      try {
        wasmExports.tinyasr_dealloc(outputScratchPtr, OUTPUT_BUFFER_CAPACITY);
      } catch {
        // 忽略旧实例释放
      }
      outputScratchPtr = 0;
    }

    const modelPtr = exports.tinyasr_alloc(modelRaw.byteLength);
    new Uint8Array(exports.memory.buffer, modelPtr, modelRaw.byteLength).set(modelRaw);

    const vadPtr = exports.tinyasr_alloc(vadRaw.byteLength);
    new Uint8Array(exports.memory.buffer, vadPtr, vadRaw.byteLength).set(vadRaw);

    let loadResult = 0;
    try {
      loadResult = exports.tinyasr_load(modelPtr, modelRaw.byteLength, vadPtr, vadRaw.byteLength);
    } finally {
      exports.tinyasr_dealloc(modelPtr, modelRaw.byteLength);
      exports.tinyasr_dealloc(vadPtr, vadRaw.byteLength);
    }

    if (loadResult < 0) {
      throw new Error(`tinyasr_load returned error code ${loadResult}`);
    }

    wasmExports = exports;
    engineHandle = loadResult;
    loadedModelKey = payload.modelKey;
    ensureOutputScratch(exports);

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
  if (!wasmExports) {
    postError("worker-init-failed", "TinyASR WASM is not initialized", requestId);
    return;
  }
  try {
    releaseActiveSession();
    const sessionPtr = wasmExports.tinyasr_session_new(engineHandle);
    if (sessionPtr < 0) {
      throw new Error(`tinyasr_session_new failed with code ${sessionPtr}`);
    }
    activeSessionPtr = sessionPtr;
    lastPartialText = "";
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
  if (!wasmExports || activeSessionPtr <= 0 || pcm.length === 0) return;

  const byteLen = pcm.byteLength;
  const pcmPtr = wasmExports.tinyasr_alloc(byteLen);
  try {
    new Float32Array(wasmExports.memory.buffer, pcmPtr, pcm.length).set(pcm);
    const outPtr = ensureOutputScratch(wasmExports);
    const written = wasmExports.tinyasr_session_push(
      activeSessionPtr,
      pcmPtr,
      pcm.length,
      outPtr,
      OUTPUT_BUFFER_CAPACITY,
    );
    if (written > 0) {
      const text = readUtf8FromWasm(wasmExports, outPtr, Math.min(written, OUTPUT_BUFFER_CAPACITY));
      if (text && text !== lastPartialText) {
        lastPartialText = text;
        postMessageOut({ type: "partial", text });
      }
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
  if (!wasmExports || activeSessionPtr <= 0) {
    postMessageOut({ type: "finished", requestId, text: "" });
    return;
  }
  try {
    const outPtr = ensureOutputScratch(wasmExports);
    const written = wasmExports.tinyasr_session_finish(
      activeSessionPtr,
      outPtr,
      OUTPUT_BUFFER_CAPACITY,
    );
    const text =
      written > 0
        ? readUtf8FromWasm(wasmExports, outPtr, Math.min(written, OUTPUT_BUFFER_CAPACITY))
        : lastPartialText;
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

self.onmessage = (event: MessageEvent<TinyAsrWorkerInMessage>) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object") return;
  switch (msg.type) {
    case "init":
      void handleInit(msg);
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
      releaseActiveSession();
      break;
    case "dispose":
      releaseActiveSession();
      if (wasmExports && outputScratchPtr > 0) {
        try {
          wasmExports.tinyasr_dealloc(outputScratchPtr, OUTPUT_BUFFER_CAPACITY);
        } catch {
          // 忽略
        }
        outputScratchPtr = 0;
      }
      wasmExports = null;
      loadedModelKey = null;
      engineHandle = 0;
      break;
  }
};
