import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getTinyAsrSupportInfo,
  readSttEnginePreference,
  STT_ENGINE_PREFERENCE_STORAGE_KEY,
  writeSttEnginePreference,
} from "../src/client/lib/stt-preference";
import {
  buildTinyAsrAssetUrls,
  DEFAULT_TINYASR_MODEL_BASE_URL,
  DEFAULT_TINYASR_MODEL_MIRROR_BASE_URLS,
  DEFAULT_TINYASR_SOURCE_CONNECT_TIMEOUT_MS,
  DEFAULT_TINYASR_WASM_BASE_URL,
  DEFAULT_TINYASR_WASM_MIRROR_BASE_URLS,
  detectTinyAsrWasmCapabilities,
  resolveTinyAsrModelKey,
  resolveTinyAsrRuntimeConfig,
} from "../src/client/lib/tinyasr/config";
import {
  createTinyAsrWorkerRuntime,
  decompressGzip,
  joinTinyAsrWords,
  readCString,
  type TinyAsrWasmExports,
} from "../src/client/lib/tinyasr/tinyasr.worker";
import {
  clearTinyAsrCache,
  detectTinyAsrCacheBackend,
  formatTinyAsrBytes,
  getCachedBuffer,
  getTinyAsrCacheStatus,
  putCachedBuffer,
  TINYASR_CACHE_NAME,
} from "../src/client/lib/tinyasr/cache";
import {
  mapGetUserMediaError,
  resampleTo16kHz,
  startPcmMicrophoneCapture,
  TINYASR_TARGET_SAMPLE_RATE,
  TINYASR_WORKLET_MODULE_URL,
} from "../src/client/lib/tinyasr/audio-capture";
import {
  createTinyAsrClient,
  type TinyAsrWorkerLike,
} from "../src/client/lib/tinyasr/engine";
import {
  TinyAsrError,
  type TinyAsrLoadProgress,
  type TinyAsrWorkerInMessage,
  type TinyAsrWorkerOutMessage,
} from "../src/client/lib/tinyasr/types";
import {
  getVoiceDictationSupportInfo,
  mapSpeechRecognitionError,
} from "../src/client/hooks/useSpeechRecognition";
import { VoiceDictationStatusBar } from "../src/client/features/shared/VoiceDictationStatusBar";
// @ts-expect-error ESM script without .d.ts
import * as securityHeadersScript from "../scripts/check-security-headers.mjs";

const ROOT = resolve(process.cwd());

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

class FakeTinyAsrWorker implements TinyAsrWorkerLike {
  onmessage: ((event: MessageEvent<TinyAsrWorkerOutMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  readonly posted: TinyAsrWorkerInMessage[] = [];
  terminated = false;
  failInitWith?: { code: "model-download-failed" | "worker-init-failed"; message: string };

  postMessage(message: TinyAsrWorkerInMessage): void {
    this.posted.push(message);
    if (message.type === "init") {
      this.emit({
        type: "progress",
        progress: {
          stage: "downloading",
          file: "zh.tzf.gz",
          loadedBytes: 18_000_000,
          totalBytes: 39_000_000,
          percent: 46,
        },
      });
      if (this.failInitWith) {
        this.emit({
          type: "error",
          requestId: message.requestId,
          code: this.failInitWith.code,
          message: this.failInitWith.message,
        });
        return;
      }
      this.emit({
        type: "progress",
        progress: {
          stage: "ready",
          loadedBytes: 39_000_000,
          totalBytes: 39_000_000,
          percent: 100,
        },
      });
      this.emit({
        type: "ready",
        requestId: message.requestId,
        modelKey: message.modelKey,
        wasmFile: message.wasmCacheKey,
      });
      return;
    }

    if (message.type === "start") {
      this.emit({ type: "started", requestId: message.requestId });
      return;
    }

    if (message.type === "push") {
      this.emit({ type: "partial", text: "二次函数顶点" });
      return;
    }

    if (message.type === "finish") {
      this.emit({ type: "final", text: "二次函数顶点坐标怎么求？" });
      this.emit({
        type: "finished",
        requestId: message.requestId,
        text: "二次函数顶点坐标怎么求？",
      });
    }
  }

  emit(data: TinyAsrWorkerOutMessage): void {
    this.onmessage?.({ data } as MessageEvent<TinyAsrWorkerOutMessage>);
  }

  terminate(): void {
    this.terminated = true;
  }
}

describe("TinyASR 浏览器端本地语音转文字（STT）服务层与 UI 接入", () => {
  const originalWindow = globalThis.window;
  const originalNavigator = globalThis.navigator;
  const originalWorker = globalThis.Worker;
  const originalCaches = (globalThis as { caches?: CacheStorage }).caches;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalWindow === undefined) {
      // @ts-expect-error restore Node global
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
    if (originalNavigator !== undefined) {
      Object.defineProperty(globalThis, "navigator", {
        value: originalNavigator,
        configurable: true,
        writable: true,
      });
    }
    if (originalWorker === undefined) {
      // @ts-expect-error restore Node global
      delete globalThis.Worker;
    } else {
      globalThis.Worker = originalWorker;
    }
    if (originalCaches === undefined) {
      delete (globalThis as { caches?: CacheStorage }).caches;
    } else {
      Object.defineProperty(globalThis, "caches", {
        value: originalCaches,
        configurable: true,
        writable: true,
      });
    }
  });

  describe("1. WASM 特性检测、模型清单配置与引擎偏好持久化", () => {
    it("正确检测 WASM SIMD128 / Relaxed SIMD 并按语言构建模型与 VAD 下载地址", () => {
      const caps = detectTinyAsrWasmCapabilities();
      expect(caps.simd128).toBe(true);
      expect(["tinyasr-relaxed.wasm", "tinyasr.wasm"]).toContain(caps.selectedWasmFile);

      expect(resolveTinyAsrModelKey("zh-CN")).toBe("zh");
      expect(resolveTinyAsrModelKey("en")).toBe("en");

      const cfg = resolveTinyAsrRuntimeConfig();
      expect(cfg.modelBaseUrl).toBe(DEFAULT_TINYASR_MODEL_BASE_URL);
      expect(cfg.modelBaseUrl).toBe(
        "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models",
      );
      expect(cfg.wasmBaseUrl).toBe(DEFAULT_TINYASR_WASM_BASE_URL);
      expect(cfg.wasmBaseUrl).toBe("https://dkaraush.github.io/tinyasr/web");

      const defaultZhAssets = buildTinyAsrAssetUrls("zh-CN", cfg);
      expect(defaultZhAssets.modelUrl).toBe(
        "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/zh.tzf.gz",
      );
      expect(defaultZhAssets.vadUrl).toBe(
        "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/silero_vad.onnx.gz",
      );
      expect(defaultZhAssets.wasmUrl).toMatch(
        /^https:\/\/dkaraush\.github\.io\/tinyasr\/web\/tinyasr(-relaxed)?\.wasm$/,
      );

      const zhAssets = buildTinyAsrAssetUrls("zh-CN", {
        modelBaseUrl: "https://cdn.example.com/tinyasr/",
        wasmBaseUrl: "https://wasm.example.com/tinyasr/",
        cacheVersion: "v1",
      });
      expect(zhAssets.modelUrl).toBe("https://cdn.example.com/tinyasr/zh.tzf.gz");
      expect(zhAssets.vadUrl).toBe("https://cdn.example.com/tinyasr/silero_vad.onnx.gz");
      expect(zhAssets.wasmUrl).toMatch(/^https:\/\/wasm\.example\.com\/tinyasr\/tinyasr(-relaxed)?\.wasm$/);

      const enAssets = buildTinyAsrAssetUrls("en", {
        modelBaseUrl: "https://cdn.example.com/tinyasr",
        wasmBaseUrl: "https://cdn.example.com/tinyasr",
        cacheVersion: "v1",
      });
      expect(enAssets.modelKey).toBe("en");
      expect(enAssets.modelUrl).toBe("https://cdn.example.com/tinyasr/en-ru-uk.tzf.gz");

      // 多镜像回退列表校验：默认包含 hf-mirror.com，且自定义源优先级最高
      expect(DEFAULT_TINYASR_SOURCE_CONNECT_TIMEOUT_MS).toBeGreaterThanOrEqual(8_000);
      expect(DEFAULT_TINYASR_MODEL_MIRROR_BASE_URLS[0]).toContain("hf-mirror.com");
      expect(DEFAULT_TINYASR_WASM_MIRROR_BASE_URLS.some((u) => u.includes("hf-mirror.com"))).toBe(
        true,
      );
      expect(defaultZhAssets.modelUrls).toEqual([
        "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/zh.tzf.gz",
        "https://hf-mirror.com/TelegramMessenger/TinyASR/resolve/main/models/zh.tzf.gz",
      ]);
      expect(defaultZhAssets.vadUrls).toEqual([
        "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/silero_vad.onnx.gz",
        "https://hf-mirror.com/TelegramMessenger/TinyASR/resolve/main/models/silero_vad.onnx.gz",
      ]);
      expect(defaultZhAssets.wasmUrls[0]).toMatch(/^https:\/\/dkaraush\.github\.io\/tinyasr\/web\//);
      expect(defaultZhAssets.wasmUrls.some((u) => u.includes("hf-mirror.com"))).toBe(true);
      expect(zhAssets.modelUrls[0]).toBe("https://cdn.example.com/tinyasr/zh.tzf.gz");
      expect(zhAssets.modelUrls).toContain(
        "https://hf-mirror.com/TelegramMessenger/TinyASR/resolve/main/models/zh.tzf.gz",
      );
    });

    it("正确读写 localStorage 语音引擎偏好并派发同步事件", () => {
      const store = new Map<string, string>();
      const events: string[] = [];
      globalThis.window = {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v);
          },
        },
        dispatchEvent: (ev: Event) => {
          events.push(ev.type);
          return true;
        },
      } as unknown as Window & typeof globalThis;

      expect(readSttEnginePreference()).toBe("auto");
      writeSttEnginePreference("tinyasr");
      expect(store.get(STT_ENGINE_PREFERENCE_STORAGE_KEY)).toBe("tinyasr");
      expect(readSttEnginePreference()).toBe("tinyasr");
      expect(events.length).toBe(1);

      writeSttEnginePreference("browser");
      expect(readSttEnginePreference()).toBe("browser");
    });

    it("正确探测 TinyASR 与浏览器原生 SpeechRecognition 的综合可用性", () => {
      globalThis.window = {
        isSecureContext: true,
      } as unknown as Window & typeof globalThis;
      globalThis.Worker = class MockWorker {} as unknown as typeof Worker;
      Object.defineProperty(globalThis, "navigator", {
        value: {
          mediaDevices: {
            getUserMedia: vi.fn(),
          },
        },
        configurable: true,
        writable: true,
      });

      expect(getTinyAsrSupportInfo()).toEqual({ isSupported: true, reason: null });
      const combined = getVoiceDictationSupportInfo();
      expect(combined.isSupported).toBe(true);
      expect(combined.isTinyAsrAvailable).toBe(true);
      expect(combined.isBrowserSpeechAvailable).toBe(false);
    });
  });

  describe("2. 持久化模型缓存（Cache API 读写、统计与清除）", () => {
    it("通过 Cache API 缓存模型二进制并支持状态统计与一键清除", async () => {
      const bucket = new Map<string, Response>();
      const mockCache = {
        match: async (req: RequestInfo | URL) => {
          const key = typeof req === "string" ? req : req instanceof URL ? req.toString() : req.url;
          const hit = bucket.get(key);
          return hit ? hit.clone() : undefined;
        },
        put: async (req: RequestInfo | URL, res: Response) => {
          const key = typeof req === "string" ? req : req instanceof URL ? req.toString() : req.url;
          bucket.set(key, res);
        },
        keys: async () => [...bucket.keys()].map((url) => new Request(url)),
      };
      const mockCaches = {
        open: vi.fn(async (name: string) => {
          expect(name).toBe(TINYASR_CACHE_NAME);
          return mockCache;
        }),
        delete: vi.fn(async () => {
          bucket.clear();
          return true;
        }),
      };

      Object.defineProperty(globalThis, "caches", {
        value: mockCaches,
        configurable: true,
        writable: true,
      });

      expect(detectTinyAsrCacheBackend()).toBe("cache-api");

      const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
      const saved = await putCachedBuffer("v1/silero_vad.onnx.gz", payload);
      expect(saved).toBe(true);

      const loaded = await getCachedBuffer("v1/silero_vad.onnx.gz");
      expect(loaded?.byteLength).toBe(8);

      const status = await getTinyAsrCacheStatus();
      expect(status.backend).toBe("cache-api");
      expect(status.entries).toHaveLength(1);
      expect(status.entries[0]?.key).toBe("v1/silero_vad.onnx.gz");
      expect(status.totalBytes).toBe(8);
      expect(formatTinyAsrBytes(2 * 1024 * 1024)).toBe("2.0 MB");

      await clearTinyAsrCache();
      const afterClear = await getTinyAsrCacheStatus();
      expect(afterClear.entries).toHaveLength(0);
      expect(afterClear.totalBytes).toBe(0);
    });
  });

  describe("3. 16 kHz PCM 重采样与麦克风权限错误映射", () => {
    it("将 48 kHz 单声道 Float32 PCM 准确重采样为 16 kHz", () => {
      const input48k = new Float32Array(480);
      for (let i = 0; i < input48k.length; i += 1) {
        input48k[i] = i / 480;
      }
      const out16k = resampleTo16kHz(input48k, 48_000);
      expect(TINYASR_TARGET_SAMPLE_RATE).toBe(16_000);
      expect(out16k.length).toBe(160);
      expect(out16k[0]).toBeCloseTo(0, 4);
      expect(out16k[159]).toBeCloseTo(477 / 480, 2);

      const sameRate = resampleTo16kHz(new Float32Array([0.1, 0.2]), 16_000);
      expect(sameRate.length).toBe(2);
    });

    it("麦克风权限拒绝映射为不可降级重试的 not-allowed 错误，并生成友好中文提示", () => {
      const denied = mapGetUserMediaError({ name: "NotAllowedError" });
      expect(denied).toBeInstanceOf(TinyAsrError);
      expect(denied.code).toBe("not-allowed");
      expect(denied.recoverableWithBrowserFallback).toBe(false);

      expect(mapSpeechRecognitionError("model-download-failed", "zh-CN")).toContain("首次下载失败");
      expect(mapSpeechRecognitionError("wasm-unsupported", "zh-CN")).toContain("WebAssembly SIMD");
      expect(mapSpeechRecognitionError("model-download-failed", "en")).toContain("download");
    });
  });

  describe("4. TinyAsrClient Worker 通信协议（进度、增量转写、结束与错误）", () => {
    it("完整跑通初始化下载进度 -> 麦克风采集 -> partial 增量 -> stop 终态转写", async () => {
      const worker = new FakeTinyAsrWorker();
      const emitPcmHolder: { fn: ((chunk: Float32Array) => void) | null } = { fn: null };
      const stopMicMock = vi.fn(async () => {});

      const client = createTinyAsrClient({
        createWorker: () => worker,
        startMicCapture: async ({ onPcmChunk }) => {
          emitPcmHolder.fn = onPcmChunk;
          return { stop: stopMicMock };
        },
      });

      const progressEvents: TinyAsrLoadProgress[] = [];
      const partials: string[] = [];
      const finals: string[] = [];
      const onMicRequesting = vi.fn();
      const onListening = vi.fn();

      await client.start("zh-CN", {
        onProgress: (p) => progressEvents.push(p),
        onMicRequesting,
        onListening,
        onPartialTranscript: (t) => partials.push(t),
        onFinalTranscript: (t) => finals.push(t),
      });

      expect(progressEvents.some((p) => p.stage === "downloading" && p.percent === 46)).toBe(true);
      expect(onMicRequesting).toHaveBeenCalledTimes(1);
      expect(onListening).toHaveBeenCalledTimes(1);

      emitPcmHolder.fn?.(new Float32Array(1600));
      expect(partials).toEqual(["二次函数顶点"]);

      const finishedText = await client.stop();
      expect(stopMicMock).toHaveBeenCalledTimes(1);
      expect(finishedText).toBe("二次函数顶点坐标怎么求？");
      expect(finals).toEqual(["二次函数顶点坐标怎么求？"]);

      await client.dispose();
      expect(worker.terminated).toBe(true);
    });

    it("模型下载失败时抛出可降级 TinyAsrError 供上层自动切换浏览器 SpeechRecognition", async () => {
      const worker = new FakeTinyAsrWorker();
      worker.failInitWith = {
        code: "model-download-failed",
        message: "HTTP 503",
      };

      const client = createTinyAsrClient({
        createWorker: () => worker,
        startMicCapture: async () => ({ stop: async () => {} }),
      });

      await expect(client.start("zh-CN", {})).rejects.toMatchObject({
        name: "TinyAsrError",
        code: "model-download-failed",
        recoverableWithBrowserFallback: true,
      });
    });

    it("真实 Worker 运行时严格对齐 dkaraush/tinyasr WASM C-API（imports、6参load、7参session_new、JSON事件与gzip魔数校验）", async () => {
      // 1. gzip 魔数校验：真实 gzip 正常解压；非 gzip 原始字节直接透传
      const plainBytes = new TextEncoder().encode("already-decompressed-model-bytes");
      const plainOut = await decompressGzip(
        plainBytes.buffer.slice(plainBytes.byteOffset, plainBytes.byteOffset + plainBytes.byteLength),
      );
      expect(new TextDecoder().decode(plainOut)).toBe("already-decompressed-model-bytes");

      const gzBytes = gzipSync(Buffer.from("compressed-tzf-payload", "utf8"));
      const gzOut = await decompressGzip(
        gzBytes.buffer.slice(gzBytes.byteOffset, gzBytes.byteOffset + gzBytes.byteLength),
      );
      expect(new TextDecoder().decode(gzOut)).toBe("compressed-tzf-payload");

      // 2. 拼词规则校验（join / 空格 / 换行）
      expect(
        joinTinyAsrWords([
          { text: "Hello" },
          { text: "world" },
          { text: "!", join: true },
          { text: "\n" },
          { text: "二次函数", join: true },
          { text: "顶点", join: true },
        ]),
      ).toBe("Hello world!\n二次函数顶点");

      // 3. 完整模拟 dkaraush/tinyasr WASM 线性内存与真实 C-API 导出表
      const memory = new WebAssembly.Memory({ initial: 2 });
      let bumpOffset = 1024;
      const alloc = (size: number): number => {
        const ptr = bumpOffset;
        bumpOffset += Math.max(8, Math.ceil(size / 8) * 8);
        return ptr;
      };
      const writeCString = (text: string): number => {
        const encoded = new TextEncoder().encode(`${text}\0`);
        const ptr = alloc(encoded.byteLength);
        new Uint8Array(memory.buffer, ptr, encoded.byteLength).set(encoded);
        return ptr;
      };

      const freedPtrs: Array<[number, number]> = [];
      const seenSessionLangs: string[] = [];
      let pushCount = 0;

      const mockExports: TinyAsrWasmExports = {
        memory,
        tinyasr_alloc: vi.fn((size: number) => alloc(size)),
        tinyasr_dealloc: vi.fn((ptr: number, size: number) => {
          freedPtrs.push([ptr, size]);
        }),
        tinyasr_clock: vi.fn(() => 123.45),
        tinyasr_load: vi.fn(
          (
            modelPtr: number,
            modelLen: number,
            vadPtr: number,
            vadLen: number,
            errPtr: number,
            errCap: number,
          ) => {
            expect(modelPtr).toBeGreaterThan(0);
            expect(modelLen).toBeGreaterThan(0);
            expect(vadPtr).toBeGreaterThan(0);
            expect(vadLen).toBeGreaterThan(0);
            expect(errPtr).toBeGreaterThan(0);
            expect(errCap).toBe(256);
            return 42; // non-zero model handle
          },
        ),
        tinyasr_session_new: vi.fn(
          (
            modelHandle: number,
            langPtr: number,
            clock: number,
            beam: number,
            flags: number,
            errPtr: number,
            errCap: number,
          ) => {
            expect(modelHandle).toBe(42);
            expect(clock).toBe(123.45);
            expect(beam).toBe(1);
            expect(flags).toBe(0);
            expect(errPtr).toBeGreaterThan(0);
            expect(errCap).toBe(512);
            seenSessionLangs.push(readCString(memory, langPtr));
            return 99; // non-zero session pointer
          },
        ),
        tinyasr_session_push: vi.fn((sessionPtr: number, pcmPtr: number, pcmLen: number) => {
          expect(sessionPtr).toBe(99);
          expect(pcmPtr).toBeGreaterThan(0);
          expect(pcmLen).toBe(1600);
          pushCount += 1;
          if (pushCount === 1) {
            return writeCString(
              JSON.stringify([
                { type: "commit", words: [{ text: "二次函数" }] },
                {
                  type: "partial",
                  open: [{ text: "顶点", join: true }],
                  tail: [{ text: "坐标", join: true }],
                },
              ]),
            );
          }
          return writeCString(
            JSON.stringify([
              {
                type: "replace",
                words: [
                  { text: "二次函数" },
                  { text: "顶点坐标", join: true },
                ],
              },
              {
                type: "partial",
                open: [{ text: "怎么", join: true }],
                tail: [{ text: "求", join: true }],
              },
            ]),
          );
        }),
        tinyasr_session_finish: vi.fn((sessionPtr: number) => {
          expect(sessionPtr).toBe(99);
          return writeCString(
            JSON.stringify([
              {
                type: "commit",
                words: [
                  { text: "怎么求", join: true },
                  { text: "？", join: true },
                ],
              },
            ]),
          );
        }),
        tinyasr_session_free: vi.fn(),
      };

      let capturedImports: WebAssembly.Imports | undefined;
      vi.spyOn(WebAssembly, "instantiate").mockImplementation((async (
        _bytes: BufferSource,
        imports?: WebAssembly.Imports,
      ) => {
        capturedImports = imports;
        return {
          module: {} as WebAssembly.Module,
          instance: { exports: mockExports as unknown as WebAssembly.Exports } as WebAssembly.Instance,
        };
      }) as unknown as typeof WebAssembly.instantiate);

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith(".wasm")) {
          return new Response(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
        }
        if (url.endsWith(".gz")) {
          return new Response(gzipSync(Buffer.from(`payload:${url}`, "utf8")));
        }
        return new Response("not found", { status: 404 });
      });

      const outMessages: TinyAsrWorkerOutMessage[] = [];
      const runtime = createTinyAsrWorkerRuntime((msg) => outMessages.push(msg));

      // 中文模式（zh -> "zh-Hans"）
      const zhAssets = buildTinyAsrAssetUrls("zh-CN");
      await runtime.handleMessage({
        type: "init",
        requestId: 1,
        locale: "zh-CN",
        modelKey: zhAssets.modelKey,
        modelUrl: zhAssets.modelUrl,
        vadUrl: zhAssets.vadUrl,
        wasmUrl: zhAssets.wasmUrl,
        modelCacheKey: zhAssets.modelCacheKey,
        vadCacheKey: zhAssets.vadCacheKey,
        wasmCacheKey: zhAssets.wasmCacheKey,
        expectedModelBytes: zhAssets.expectedModelBytes,
        expectedVadBytes: zhAssets.expectedVadBytes,
        expectedWasmBytes: zhAssets.expectedWasmBytes,
      });

      expect(Object.keys(capturedImports ?? {})).toEqual(["env"]);
      expect(Object.keys((capturedImports?.env ?? {}) as Record<string, unknown>)).toEqual(["now"]);
      const nowFn = (capturedImports?.env as { now: () => number }).now;
      expect(typeof nowFn()).toBe("number");
      expect(outMessages.some((m) => m.type === "ready" && m.requestId === 1)).toBe(true);
      expect(freedPtrs.length).toBeGreaterThanOrEqual(3);

      await runtime.handleMessage({ type: "start", requestId: 2 });
      expect(seenSessionLangs).toEqual(["zh-Hans"]);
      expect(outMessages.some((m) => m.type === "started" && m.requestId === 2)).toBe(true);

      await runtime.handleMessage({ type: "push", pcm: new Float32Array(1600) });
      await runtime.handleMessage({ type: "push", pcm: new Float32Array(1600) });
      await runtime.handleMessage({ type: "finish", requestId: 3 });

      const partials = outMessages
        .filter((m): m is Extract<TinyAsrWorkerOutMessage, { type: "partial" }> => m.type === "partial")
        .map((m) => m.text);
      expect(partials).toEqual(["二次函数顶点坐标", "二次函数顶点坐标怎么求"]);

      const finalMsg = outMessages.find(
        (m): m is Extract<TinyAsrWorkerOutMessage, { type: "final" }> => m.type === "final",
      );
      expect(finalMsg?.text).toBe("二次函数顶点坐标怎么求？");
      expect(mockExports.tinyasr_session_free).toHaveBeenCalledWith(99);

      // 英文模式（en -> "en"）
      const enAssets = buildTinyAsrAssetUrls("en");
      await runtime.handleMessage({
        type: "init",
        requestId: 4,
        locale: "en",
        modelKey: enAssets.modelKey,
        modelUrl: enAssets.modelUrl,
        vadUrl: enAssets.vadUrl,
        wasmUrl: enAssets.wasmUrl,
        modelCacheKey: enAssets.modelCacheKey,
        vadCacheKey: enAssets.vadCacheKey,
        wasmCacheKey: enAssets.wasmCacheKey,
        expectedModelBytes: enAssets.expectedModelBytes,
        expectedVadBytes: enAssets.expectedVadBytes,
        expectedWasmBytes: enAssets.expectedWasmBytes,
      });
      await runtime.handleMessage({ type: "start", requestId: 5 });
      expect(seenSessionLangs).toEqual(["zh-Hans", "en"]);
    });

    it("tinyasr_load 返回 0 时从 errPtr 读取 C 字符串错误并上报 worker-init-failed", async () => {
      const memory = new WebAssembly.Memory({ initial: 1 });
      let bumpOffset = 512;
      const mockExports: TinyAsrWasmExports = {
        memory,
        tinyasr_alloc: (size: number) => {
          const ptr = bumpOffset;
          bumpOffset += Math.max(8, Math.ceil(size / 8) * 8);
          return ptr;
        },
        tinyasr_dealloc: vi.fn(),
        tinyasr_clock: () => 0,
        tinyasr_load: (_mPtr, _mLen, _vPtr, _vLen, errPtr) => {
          const msg = new TextEncoder().encode("invalid tzf header\0");
          new Uint8Array(memory.buffer, errPtr, msg.byteLength).set(msg);
          return 0;
        },
        tinyasr_session_new: () => 0,
        tinyasr_session_push: () => 0,
        tinyasr_session_finish: () => 0,
        tinyasr_session_free: () => {},
      };

      vi.spyOn(WebAssembly, "instantiate").mockImplementation((async () => ({
        module: {} as WebAssembly.Module,
        instance: { exports: mockExports as unknown as WebAssembly.Exports } as WebAssembly.Instance,
      })) as unknown as typeof WebAssembly.instantiate);

      vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(new Uint8Array([1, 2, 3, 4])));

      const outMessages: TinyAsrWorkerOutMessage[] = [];
      const runtime = createTinyAsrWorkerRuntime((msg) => outMessages.push(msg));
      const assets = buildTinyAsrAssetUrls("zh-CN");
      await runtime.handleMessage({
        type: "init",
        requestId: 10,
        locale: "zh-CN",
        modelKey: assets.modelKey,
        modelUrl: assets.modelUrl,
        vadUrl: assets.vadUrl,
        wasmUrl: assets.wasmUrl,
        modelCacheKey: assets.modelCacheKey,
        vadCacheKey: assets.vadCacheKey,
        wasmCacheKey: assets.wasmCacheKey,
        expectedModelBytes: assets.expectedModelBytes,
        expectedVadBytes: assets.expectedVadBytes,
        expectedWasmBytes: assets.expectedWasmBytes,
      });

      expect(outMessages).toContainEqual({
        type: "error",
        requestId: 10,
        code: "worker-init-failed",
        message: "invalid tzf header",
      });
    });

    it("worker.onerror 触发后销毁旧 Worker、清空 loadedModelKey，后续 ensureLoaded 与 start 自动重建 Worker 并恢复识别", async () => {
      const createdWorkers: FakeTinyAsrWorker[] = [];
      const stopMic1 = vi.fn(async () => {});
      const stopMic2 = vi.fn(async () => {});
      let micCall = 0;

      const client = createTinyAsrClient({
        createWorker: () => {
          const w = new FakeTinyAsrWorker();
          createdWorkers.push(w);
          return w;
        },
        startMicCapture: async () => {
          micCall += 1;
          return { stop: micCall === 1 ? stopMic1 : stopMic2 };
        },
      });

      const errors: TinyAsrError[] = [];
      await client.start("zh-CN", {
        onError: (err) => errors.push(err),
      });
      expect(createdWorkers).toHaveLength(1);
      expect(createdWorkers[0].terminated).toBe(false);

      // 模拟 Worker 运行时崩溃
      createdWorkers[0].onerror?.({
        message: "WASM memory access out of bounds",
      } as ErrorEvent);

      expect(createdWorkers[0].terminated).toBe(true);
      expect(errors).toHaveLength(1);
      expect(errors[0].code).toBe("worker-init-failed");
      expect(stopMic1).toHaveBeenCalledTimes(1);

      // 紧接着调用 ensureLoaded 和 start，应创建全新的 Worker 并完成初始化与识别
      await client.ensureLoaded("zh-CN");
      expect(createdWorkers).toHaveLength(2);
      expect(createdWorkers[1].posted.some((m) => m.type === "init")).toBe(true);

      await client.start("zh-CN", {});
      const result = await client.stop();
      expect(result).toBe("二次函数顶点坐标怎么求？");
      expect(stopMic2).toHaveBeenCalledTimes(1);

      await client.dispose();
      expect(createdWorkers[1].terminated).toBe(true);
    });

    it("sendRequest 超时时自动 teardownWorker 销毁卡死 Worker，下一次 start 可自动重建恢复", async () => {
      const createdWorkers: FakeTinyAsrWorker[] = [];
      class HangingFirstWorker extends FakeTinyAsrWorker {
        override postMessage(message: TinyAsrWorkerInMessage): void {
          this.posted.push(message);
          // 故意不回复 init，模拟永久挂起
        }
      }

      const client = createTinyAsrClient({
        createWorker: () => {
          const w = createdWorkers.length === 0 ? new HangingFirstWorker() : new FakeTinyAsrWorker();
          createdWorkers.push(w);
          return w;
        },
        startMicCapture: async () => ({ stop: async () => {} }),
        timeouts: { init: 30, start: 30, finish: 30 },
      });

      await expect(client.ensureLoaded("zh-CN")).rejects.toMatchObject({
        name: "TinyAsrError",
        code: "worker-init-failed",
        recoverableWithBrowserFallback: true,
      });

      expect(createdWorkers).toHaveLength(1);
      expect(createdWorkers[0].terminated).toBe(true);

      // 第二次调用应自动重建 Worker 并成功完成识别
      await client.start("zh-CN", {});
      expect(createdWorkers).toHaveLength(2);
      const text = await client.stop();
      expect(text).toBe("二次函数顶点坐标怎么求？");
      await client.dispose();
    });

    it("重复调用 start() 时先释放上一次残留的 captureSession，防止麦克风轨道泄漏", async () => {
      const stopFirst = vi.fn(async () => {});
      const stopSecond = vi.fn(async () => {});
      let count = 0;

      const client = createTinyAsrClient({
        createWorker: () => new FakeTinyAsrWorker(),
        startMicCapture: async () => {
          count += 1;
          return { stop: count === 1 ? stopFirst : stopSecond };
        },
      });

      await client.start("zh-CN", {});
      expect(stopFirst).not.toHaveBeenCalled();

      // 未调用 stop/cancel 直接再次 start()
      await client.start("zh-CN", {});
      expect(stopFirst).toHaveBeenCalledTimes(1);
      expect(stopSecond).not.toHaveBeenCalled();

      await client.dispose();
      expect(stopSecond).toHaveBeenCalledTimes(1);
    });

    it("TinyASR Worker 主源连接超时自动切换 hf-mirror.com 镜像源并完成初始化", async () => {
      const memory = new WebAssembly.Memory({ initial: 1 });
      let bumpOffset = 512;
      const mockExports: TinyAsrWasmExports = {
        memory,
        tinyasr_alloc: (size: number) => {
          const ptr = bumpOffset;
          bumpOffset += Math.max(8, Math.ceil(size / 8) * 8);
          return ptr;
        },
        tinyasr_dealloc: vi.fn(),
        tinyasr_clock: () => 0,
        tinyasr_load: () => 7,
        tinyasr_session_new: () => 0,
        tinyasr_session_push: () => 0,
        tinyasr_session_finish: () => 0,
        tinyasr_session_free: () => {},
      };

      vi.spyOn(WebAssembly, "instantiate").mockImplementation((async () => ({
        module: {} as WebAssembly.Module,
        instance: { exports: mockExports as unknown as WebAssembly.Exports } as WebAssembly.Instance,
      })) as unknown as typeof WebAssembly.instantiate);

      const attemptedUrls: string[] = [];
      const primaryAbortedSignals: boolean[] = [];

      vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        const url = String(input);
        attemptedUrls.push(url);
        const signal = init?.signal;

        // 模拟境外主源（dkaraush.github.io / huggingface.co）永久挂起直到单源超时 abort
        if (url.includes("dkaraush.github.io") || url.includes("huggingface.co")) {
          return new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              primaryAbortedSignals.push(Boolean(signal.aborted));
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }

        // 国内镜像 hf-mirror.com 立即成功返回
        if (url.endsWith(".wasm")) {
          return Promise.resolve(new Response(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0])));
        }
        return Promise.resolve(new Response(gzipSync(Buffer.from(`mirror:${url}`, "utf8"))));
      });

      const outMessages: TinyAsrWorkerOutMessage[] = [];
      const runtime = createTinyAsrWorkerRuntime((msg) => outMessages.push(msg));
      const assets = buildTinyAsrAssetUrls("zh-CN", {
        ...resolveTinyAsrRuntimeConfig(),
        sourceConnectTimeoutMs: 25,
      });

      await runtime.handleMessage({
        type: "init",
        requestId: 21,
        locale: "zh-CN",
        modelKey: assets.modelKey,
        modelUrl: assets.modelUrl,
        vadUrl: assets.vadUrl,
        wasmUrl: assets.wasmUrl,
        modelUrls: assets.modelUrls,
        vadUrls: assets.vadUrls,
        wasmUrls: assets.wasmUrls,
        sourceConnectTimeoutMs: 25,
        modelCacheKey: assets.modelCacheKey,
        vadCacheKey: assets.vadCacheKey,
        wasmCacheKey: assets.wasmCacheKey,
        expectedModelBytes: assets.expectedModelBytes,
        expectedVadBytes: assets.expectedVadBytes,
        expectedWasmBytes: assets.expectedWasmBytes,
      });

      expect(primaryAbortedSignals).toEqual([true, true, true]);
      expect(attemptedUrls.some((u) => u.includes("huggingface.co"))).toBe(true);
      expect(attemptedUrls.some((u) => u.includes("hf-mirror.com"))).toBe(true);
      expect(outMessages.some((m) => m.type === "ready" && m.requestId === 21)).toBe(true);
      expect(outMessages.some((m) => m.type === "error")).toBe(false);
    });

    it("TinyASR Worker 下载中途收到 cancel 时立即中止在途 fetch、不写损坏缓存且不发送错误消息", async () => {
      const cachePutSpy = vi.fn();
      const mockCache = {
        match: async () => undefined,
        put: cachePutSpy,
        keys: async () => [],
      };
      Object.defineProperty(globalThis, "caches", {
        value: {
          open: async () => mockCache,
          delete: async () => true,
        },
        configurable: true,
        writable: true,
      });

      let capturedSignal: AbortSignal | undefined;
      let fetchStartedResolve!: () => void;
      const fetchStarted = new Promise<void>((r) => {
        fetchStartedResolve = r;
      });

      vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
        capturedSignal = init?.signal ?? undefined;
        fetchStartedResolve();
        return new Promise<Response>((_resolve, reject) => {
          capturedSignal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      });

      const outMessages: TinyAsrWorkerOutMessage[] = [];
      const runtime = createTinyAsrWorkerRuntime((msg) => outMessages.push(msg));
      const assets = buildTinyAsrAssetUrls("zh-CN");

      const initPromise = runtime.handleMessage({
        type: "init",
        requestId: 31,
        locale: "zh-CN",
        modelKey: assets.modelKey,
        modelUrl: assets.modelUrl,
        vadUrl: assets.vadUrl,
        wasmUrl: assets.wasmUrl,
        modelUrls: assets.modelUrls,
        vadUrls: assets.vadUrls,
        wasmUrls: assets.wasmUrls,
        sourceConnectTimeoutMs: 5_000,
        modelCacheKey: assets.modelCacheKey,
        vadCacheKey: assets.vadCacheKey,
        wasmCacheKey: assets.wasmCacheKey,
        expectedModelBytes: assets.expectedModelBytes,
        expectedVadBytes: assets.expectedVadBytes,
        expectedWasmBytes: assets.expectedWasmBytes,
      });

      await fetchStarted;
      expect(capturedSignal).toBeDefined();
      expect(capturedSignal?.aborted).toBe(false);

      await runtime.handleMessage({ type: "cancel" });
      await initPromise;

      expect(capturedSignal?.aborted).toBe(true);
      expect(cachePutSpy).not.toHaveBeenCalled();
      expect(outMessages.some((m) => m.type === "error")).toBe(false);
    });
  });

  describe("4b. 麦克风采集安全清理与同源静态 AudioWorklet 加固", () => {
    const originalAudioWorkletNode = (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;

    afterEach(() => {
      if (originalAudioWorkletNode === undefined) {
        delete (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
      } else {
        (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = originalAudioWorkletNode;
      }
    });

    it("通过同源静态路径 /tinyasr-pcm-processor.js 加载 AudioWorklet，绝不使用 blob: URL", async () => {
      const staticProcessorSrc = readRepoFile("public/tinyasr-pcm-processor.js");
      expect(staticProcessorSrc).toContain("AudioWorkletProcessor");
      expect(staticProcessorSrc).toContain('registerProcessor("trieduos-tinyasr-pcm-processor"');

      const audioCaptureSrc = readRepoFile("src/client/lib/tinyasr/audio-capture.ts");
      expect(audioCaptureSrc).not.toContain("URL.createObjectURL");
      expect(audioCaptureSrc).not.toContain("new Blob(");
      expect(TINYASR_WORKLET_MODULE_URL).toBe("/tinyasr-pcm-processor.js");

      const addModuleMock = vi.fn(async () => {});
      const trackStopMock = vi.fn();
      const closeMock = vi.fn(async () => {});
      const receivedChunks: Float32Array[] = [];
      const workletPortHolder: { fn: ((ev: MessageEvent<Float32Array>) => void) | null } = {
        fn: null,
      };

      class MockAudioWorkletNode {
        port = {
          set onmessage(fn: ((ev: MessageEvent<Float32Array>) => void) | null) {
            workletPortHolder.fn = fn;
          },
          get onmessage() {
            return workletPortHolder.fn;
          },
        };
        connect = vi.fn();
        disconnect = vi.fn();
      }

      class MockAudioContext {
        sampleRate = 16_000;
        state = "running";
        destination = {};
        audioWorklet = { addModule: addModuleMock };
        createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
        createGain = vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }));
        close = closeMock;
        resume = vi.fn(async () => {});
      }

      Object.defineProperty(globalThis, "navigator", {
        value: {
          mediaDevices: {
            getUserMedia: vi.fn(async () => ({
              getTracks: () => [{ stop: trackStopMock }],
            })),
          },
        },
        configurable: true,
        writable: true,
      });
      globalThis.window = {
        AudioContext: MockAudioContext,
      } as unknown as Window & typeof globalThis;
      (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = MockAudioWorkletNode;

      const session = await startPcmMicrophoneCapture({
        onPcmChunk: (chunk) => receivedChunks.push(chunk),
      });

      expect(addModuleMock).toHaveBeenCalledWith("/tinyasr-pcm-processor.js");
      workletPortHolder.fn?.({ data: new Float32Array([0.25, -0.25]) } as MessageEvent<Float32Array>);
      expect(receivedChunks).toHaveLength(1);
      expect(receivedChunks[0].length).toBe(2);

      await session.stop();
      expect(trackStopMock).toHaveBeenCalledTimes(1);
      expect(closeMock).toHaveBeenCalledTimes(1);
    });

    it("new AudioContext({ sampleRate: 16000 }) 抛错时回退默认采样率并重采样，不可恢复异常时确保停止所有麦克风轨道并关闭 AudioContext", async () => {
      // 场景 A: sampleRate: 16000 构造抛错 -> 回退默认 48kHz AudioContext 并重采样至 16kHz
      const trackStopA = vi.fn();
      const closeA = vi.fn(async () => {});
      const receivedA: Float32Array[] = [];
      const workletPortHolderA: { fn: ((ev: MessageEvent<Float32Array>) => void) | null } = {
        fn: null,
      };

      class MockWorkletNodeA {
        port = {
          set onmessage(fn: ((ev: MessageEvent<Float32Array>) => void) | null) {
            workletPortHolderA.fn = fn;
          },
          get onmessage() {
            return workletPortHolderA.fn;
          },
        };
        connect = vi.fn();
        disconnect = vi.fn();
      }

      class FallbackSampleRateAudioContext {
        sampleRate = 48_000;
        state = "running";
        destination = {};
        audioWorklet = { addModule: vi.fn(async () => {}) };
        createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
        createGain = vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }));
        close = closeA;
        resume = vi.fn(async () => {});

        constructor(options?: AudioContextOptions) {
          if (options?.sampleRate === 16_000) {
            throw new DOMException("Unsupported sampleRate 16000", "NotSupportedError");
          }
        }
      }

      Object.defineProperty(globalThis, "navigator", {
        value: {
          mediaDevices: {
            getUserMedia: vi.fn(async () => ({
              getTracks: () => [{ stop: trackStopA }],
            })),
          },
        },
        configurable: true,
        writable: true,
      });
      globalThis.window = {
        AudioContext: FallbackSampleRateAudioContext,
      } as unknown as Window & typeof globalThis;
      (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = MockWorkletNodeA;

      const sessionA = await startPcmMicrophoneCapture({
        onPcmChunk: (chunk) => receivedA.push(chunk),
      });
      workletPortHolderA.fn?.({ data: new Float32Array(480) } as MessageEvent<Float32Array>);
      expect(receivedA).toHaveLength(1);
      expect(receivedA[0].length).toBe(160); // 48 kHz -> 16 kHz 重采样
      await sessionA.stop();
      expect(trackStopA).toHaveBeenCalledTimes(1);
      expect(closeA).toHaveBeenCalledTimes(1);

      // 场景 B: createMediaStreamSource 抛出不可恢复异常 -> 必须停止所有 MediaStreamTrack 并关闭 AudioContext
      const trackStopB1 = vi.fn();
      const trackStopB2 = vi.fn();
      const closeB = vi.fn(async () => {});

      class BrokenAudioContext {
        sampleRate = 48_000;
        state = "running";
        destination = {};
        createMediaStreamSource = vi.fn(() => {
          throw new Error("Hardware audio graph failed");
        });
        close = closeB;
      }

      Object.defineProperty(globalThis, "navigator", {
        value: {
          mediaDevices: {
            getUserMedia: vi.fn(async () => ({
              getTracks: () => [{ stop: trackStopB1 }, { stop: trackStopB2 }],
            })),
          },
        },
        configurable: true,
        writable: true,
      });
      globalThis.window = {
        AudioContext: BrokenAudioContext,
      } as unknown as Window & typeof globalThis;

      await expect(
        startPcmMicrophoneCapture({ onPcmChunk: () => {} }),
      ).rejects.toMatchObject({
        name: "TinyAsrError",
        code: "audio-capture",
      });

      expect(trackStopB1).toHaveBeenCalledTimes(1);
      expect(trackStopB2).toHaveBeenCalledTimes(1);
      expect(closeB).toHaveBeenCalledTimes(1);
    });
  });

  describe("5. VoiceDictationStatusBar 与三端语音入口 UI 渲染校验", () => {
    it("正确渲染首次模型下载进度条、录音中本地引擎徽章、降级提示与错误恢复条", () => {
      const loadingHtml = renderToStaticMarkup(
        createElement(VoiceDictationStatusBar, {
          locale: "zh-CN",
          status: "loading_model",
          isListening: false,
          isLoadingModel: true,
          loadProgress: {
            stage: "downloading",
            file: "zh.tzf.gz",
            loadedBytes: 15_000_000,
            totalBytes: 39_000_000,
            percent: 38,
          },
          activeEngine: "tinyasr",
          enginePreference: "auto",
          isTinyAsrAvailable: true,
          isBrowserSpeechAvailable: true,
          interimTranscript: "",
          fallbackNotice: null,
          error: null,
          onStop: () => {},
          onCancel: () => {},
          onClearError: () => {},
          onEnginePreferenceChange: () => {},
        }),
      );
      expect(loadingHtml).toContain('data-testid="assistant-voice-loading-bar"');
      expect(loadingHtml).toContain('role="progressbar"');
      expect(loadingHtml).toContain("38%");

      const listeningHtml = renderToStaticMarkup(
        createElement(VoiceDictationStatusBar, {
          locale: "zh-CN",
          status: "listening",
          isListening: true,
          isLoadingModel: false,
          loadProgress: null,
          activeEngine: "tinyasr",
          enginePreference: "auto",
          isTinyAsrAvailable: true,
          isBrowserSpeechAvailable: true,
          interimTranscript: "请帮我讲一下勾股定理",
          fallbackNotice: null,
          error: null,
          onStop: () => {},
          onCancel: () => {},
          onClearError: () => {},
          onEnginePreferenceChange: () => {},
        }),
      );
      expect(listeningHtml).toContain('data-testid="assistant-voice-listening-bar"');
      expect(listeningHtml).toContain("本地 TinyASR");
      expect(listeningHtml).toContain("请帮我讲一下勾股定理");
      expect(listeningHtml).toContain('data-testid="voice-engine-quick-switch-btn"');

      const fallbackAndErrorHtml = renderToStaticMarkup(
        createElement(VoiceDictationStatusBar, {
          locale: "en",
          status: "error",
          isListening: false,
          isLoadingModel: false,
          loadProgress: null,
          activeEngine: "browser",
          enginePreference: "tinyasr",
          isTinyAsrAvailable: true,
          isBrowserSpeechAvailable: true,
          interimTranscript: "",
          fallbackNotice: null,
          error: "Unable to download local model",
          onStop: () => {},
          onCancel: () => {},
          onClearError: () => {},
          onEnginePreferenceChange: () => {},
        }),
      );
      expect(fallbackAndErrorHtml).toContain('data-testid="assistant-voice-error-bar"');
      expect(fallbackAndErrorHtml).toContain("Switch to Browser");
    });

    it("GlobalPersonalAssistant、VoiceComposeBar 与 UnifiedPreferencesDrawer 按需接入且保持首屏零静态引入 Worker", () => {
      const hookSrc = readRepoFile("src/client/hooks/useSpeechRecognition.ts");
      expect(hookSrc).toContain('import("../lib/tinyasr")');
      expect(hookSrc).not.toContain("tinyasr.worker");

      const gpaSrc = readRepoFile("src/client/features/agent/GlobalPersonalAssistant.tsx");
      expect(gpaSrc).toContain("VoiceDictationStatusBar");
      expect(gpaSrc).toContain('data-testid="assistant-voice-input-btn"');

      const composeSrc = readRepoFile("src/client/features/messaging/VoiceComposeBar.tsx");
      expect(composeSrc).toContain("useSpeechRecognition");
      expect(composeSrc).toContain("VoiceDictationStatusBar");
      expect(composeSrc).toContain("-dictate-btn");

      const prefsSrc = readRepoFile("src/client/features/shell/UnifiedPreferencesDrawer.tsx");
      expect(prefsSrc).toContain('data-testid="preferences-stt-card"');
      expect(prefsSrc).toContain('import("@/lib/tinyasr/cache")');
    });
  });

  describe("6. 安全响应头、麦克风权限策略与开源许可合规校验", () => {
    it("Nginx 与 Go 安全头中间件允许 microphone=(self)、wasm-unsafe-eval、worker blob: 与 HuggingFace 模型源", () => {
      const nginxConf = readRepoFile("deploy/baremetal/nginx-trieduos.conf");
      expect(nginxConf).toContain("microphone=(self)");
      expect(nginxConf).not.toContain("microphone=()");

      const goHeaders = readRepoFile("server/internal/router/security_headers.go");
      expect(goHeaders).toContain("microphone=(self)");
      expect(goHeaders).not.toContain("microphone=()");
      expect(goHeaders).toContain("'wasm-unsafe-eval'");
      expect(goHeaders).toContain("worker-src 'self' blob:");
      expect(goHeaders).toContain("https://huggingface.co");
      expect(goHeaders).toContain("https://*.huggingface.co");
      expect(goHeaders).toContain("https://*.hf.co");
      expect(goHeaders).toContain("https://hf-mirror.com");
      expect(goHeaders).toContain("https://*.hf-mirror.com");
      expect(goHeaders).toContain("https://dkaraush.github.io");

      const okRes = securityHeadersScript.validateUniqueSecurityHeaders([
        "X-Frame-Options",
        "SAMEORIGIN",
        "X-Content-Type-Options",
        "nosniff",
        "Referrer-Policy",
        "strict-origin-when-cross-origin",
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:",
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains",
        "Permissions-Policy",
        "camera=(), microphone=(self), geolocation=()",
      ]);
      expect(okRes.ok).toBe(true);

      const blockedRes = securityHeadersScript.validateUniqueSecurityHeaders([
        "X-Frame-Options",
        "SAMEORIGIN",
        "X-Content-Type-Options",
        "nosniff",
        "Referrer-Policy",
        "strict-origin-when-cross-origin",
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:",
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains",
        "Permissions-Policy",
        "camera=(), microphone=(), geolocation=()",
      ]);
      expect(blockedRes.ok).toBe(false);
      expect(blockedRes.errors.some((e: string) => e.includes("microphone=()"))).toBe(true);
    });

    it("docs/OSS_LICENSES.md 完整登记 dkaraush/tinyasr 与 TelegramMessenger/TinyASR (Apache-2.0)", () => {
      const ossDoc = readRepoFile("docs/OSS_LICENSES.md");
      expect(ossDoc).toContain("dkaraush/tinyasr");
      expect(ossDoc).toContain("TelegramMessenger/TinyASR");
      expect(ossDoc).toContain("Apache-2.0");
    });
  });
});
