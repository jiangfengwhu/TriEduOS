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
  detectTinyAsrWasmCapabilities,
  resolveTinyAsrModelKey,
  resolveTinyAsrRuntimeConfig,
} from "../src/client/lib/tinyasr/config";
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
  TINYASR_TARGET_SAMPLE_RATE,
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

      const zhAssets = buildTinyAsrAssetUrls("zh-CN", {
        modelBaseUrl: "https://cdn.example.com/tinyasr/",
        wasmBaseUrl: "https://wasm.example.com/tinyasr/",
        cacheVersion: "v1",
      });
      expect(zhAssets.modelUrl).toBe("https://cdn.example.com/tinyasr//zh.tzf.gz".replace("//zh", "/zh"));
      expect(zhAssets.vadUrl).toContain("silero_vad.onnx.gz");
      expect(zhAssets.wasmUrl).toMatch(/tinyasr(-relaxed)?\.wasm$/);

      const enAssets = buildTinyAsrAssetUrls("en", {
        modelBaseUrl: "https://cdn.example.com/tinyasr",
        wasmBaseUrl: "https://cdn.example.com/tinyasr",
        cacheVersion: "v1",
      });
      expect(enAssets.modelKey).toBe("en");
      expect(enAssets.modelUrl).toBe("https://cdn.example.com/tinyasr/en-ru-uk.tzf.gz");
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

      const okRes = securityHeadersScript.validateUniqueSecurityHeaders([
        "X-Frame-Options",
        "SAMEORIGIN",
        "X-Content-Type-Options",
        "nosniff",
        "Referrer-Policy",
        "strict-origin-when-cross-origin",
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
