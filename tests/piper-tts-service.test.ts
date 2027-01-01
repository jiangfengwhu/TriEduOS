import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PIPER_FALLBACK_MIRROR_BASE_URL,
  PIPER_PRIMARY_MODEL_BASE_URL,
  PIPER_XIAOYA_CONFIG_PATH,
  PIPER_XIAOYA_LICENSE_NOTICE_ZH,
  PIPER_XIAOYA_MODEL_PATH,
  PIPER_XIAOYA_VOICE_ID,
  TtsService,
  buildPiperAssetUrls,
  clearCachedPiperModel,
  fetchPiperAssetWithCache,
  getCachedPiperModelStatus,
  getTtsEnginePreference,
  setTtsEnginePreference,
  subscribeTtsEnginePreference,
  type AudioChunkPlayer,
  type PiperWorkerLike,
  type PiperWorkerRequest,
  type TtsPlaybackSnapshot,
} from "@/lib/tts";

function createMemoryCacheStorage(): CacheStorage {
  const buckets = new Map<string, Map<string, Response>>();
  return {
    async open(name: string): Promise<Cache> {
      let store = buckets.get(name);
      if (!store) {
        store = new Map();
        buckets.set(name, store);
      }
      return {
        async match(request: RequestInfo | URL) {
          const key = typeof request === "string" ? request : request.toString();
          const hit = store?.get(key);
          return hit ? hit.clone() : undefined;
        },
        async put(request: RequestInfo | URL, response: Response) {
          const key = typeof request === "string" ? request : request.toString();
          store?.set(key, response.clone());
        },
      } as unknown as Cache;
    },
    async delete(name: string): Promise<boolean> {
      return buckets.delete(name);
    },
  } as unknown as CacheStorage;
}

class MockPiperWorker implements PiperWorkerLike {
  public posted: PiperWorkerRequest[] = [];
  public terminated = false;
  public onmessage: ((event: MessageEvent) => void) | null = null;
  public onerror: ((event: ErrorEvent) => void) | null = null;

  postMessage(message: PiperWorkerRequest): void {
    this.posted.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

class MockAudioChunkPlayer implements AudioChunkPlayer {
  public chunks: Array<{ audio: Float32Array; sampleRate: number }> = [];
  public paused = false;
  public stopped = false;
  public finished = false;
  private started = false;

  constructor(
    private readonly callbacks: {
      onStartPlaying: () => void;
      onDrained: () => void;
      onError: (err: Error) => void;
    },
  ) {}

  enqueue(audio: Float32Array, sampleRate: number): void {
    this.chunks.push({ audio, sampleRate });
    if (!this.started) {
      this.started = true;
      this.callbacks.onStartPlaying();
    }
  }

  markStreamFinished(): void {
    this.finished = true;
  }

  triggerDrained(): void {
    this.callbacks.onDrained();
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  stop(): void {
    this.stopped = true;
  }
}

describe("Piper TTS 服务层、离线缓存与降级兜底", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    // @ts-expect-error clean up mocked globals
    delete globalThis.window;
    // @ts-expect-error clean up mocked globals
    delete globalThis.SpeechSynthesisUtterance;
  });

  describe("1. 模型元数据、镜像 URL 解析与偏好存储", () => {
    it("正确构造自定义镜像 -> HuggingFace 官方 -> hf-mirror 回退 URL 列表", () => {
      expect(PIPER_XIAOYA_VOICE_ID).toBe("zh_CN-xiao_ya-medium");
      expect(PIPER_XIAOYA_LICENSE_NOTICE_ZH).toContain("openspeech/BZNSYP");
      expect(PIPER_XIAOYA_LICENSE_NOTICE_ZH).toContain("非商业用途");

      const defaultUrls = buildPiperAssetUrls(PIPER_XIAOYA_MODEL_PATH);
      expect(defaultUrls).toEqual([
        `${PIPER_PRIMARY_MODEL_BASE_URL}/${PIPER_XIAOYA_MODEL_PATH}`,
        `${PIPER_FALLBACK_MIRROR_BASE_URL}/${PIPER_XIAOYA_MODEL_PATH}`,
      ]);

      const customUrls = buildPiperAssetUrls(
        PIPER_XIAOYA_MODEL_PATH,
        "https://cdn.example.edu/piper-models/",
      );
      expect(customUrls[0]).toBe(
        `https://cdn.example.edu/piper-models/${PIPER_XIAOYA_MODEL_PATH}`,
      );
      expect(customUrls[1]).toBe(
        `${PIPER_PRIMARY_MODEL_BASE_URL}/${PIPER_XIAOYA_MODEL_PATH}`,
      );
      expect(customUrls[2]).toBe(
        `${PIPER_FALLBACK_MIRROR_BASE_URL}/${PIPER_XIAOYA_MODEL_PATH}`,
      );
    });

    it("支持读写与订阅本地 TTS 引擎偏好设置", () => {
      const storage = new Map<string, string>();
      globalThis.window = {
        localStorage: {
          getItem: (k: string) => storage.get(k) ?? null,
          setItem: (k: string, v: string) => void storage.set(k, v),
        },
      } as unknown as Window & typeof globalThis;

      expect(getTtsEnginePreference()).toBe("piper");
      const received: string[] = [];
      const unsub = subscribeTtsEnginePreference((p) => received.push(p));

      setTtsEnginePreference("browser");
      expect(getTtsEnginePreference()).toBe("browser");
      expect(received).toEqual(["browser"]);

      setTtsEnginePreference("piper");
      expect(getTtsEnginePreference()).toBe("piper");
      expect(received).toEqual(["browser", "piper"]);
      unsub();
    });
  });

  describe("2. 模型持久缓存命中、下载进度回调与镜像回退", () => {
    it("首次下载报告进度并写入缓存，二次读取直接命中缓存零网络请求，支持清理缓存", async () => {
      const cacheStorage = createMemoryCacheStorage();
      const progressEvents: Array<{ percent: number | null; fromCache: boolean }> = [];

      const modelPart1 = new Uint8Array([1, 2, 3, 4]);
      const modelPart2 = new Uint8Array([5, 6, 7, 8]);
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes(PIPER_XIAOYA_CONFIG_PATH)) {
          return new Response(JSON.stringify({ audio: { sample_rate: 22050 } }), {
            status: 200,
            headers: { "Content-Type": "application/json", "Content-Length": "32" },
          });
        }
        // Stream two chunks for model
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(modelPart1);
            controller.enqueue(modelPart2);
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Length": "8" },
        });
      });

      // Download config + model
      await fetchPiperAssetWithCache(PIPER_XIAOYA_CONFIG_PATH, {
        asset: "config",
        fetchImpl: fetchMock as unknown as typeof fetch,
        cacheStorage,
      });
      const bytes1 = await fetchPiperAssetWithCache(PIPER_XIAOYA_MODEL_PATH, {
        asset: "model",
        fetchImpl: fetchMock as unknown as typeof fetch,
        cacheStorage,
        onProgress: (p) => progressEvents.push({ percent: p.percent, fromCache: p.fromCache }),
      });

      expect(Array.from(bytes1)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(progressEvents.some((e) => e.percent === 50 && !e.fromCache)).toBe(true);
      expect(progressEvents.some((e) => e.percent === 100 && !e.fromCache)).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Verify cache status
      const status = await getCachedPiperModelStatus(cacheStorage);
      expect(status.cached).toBe(true);
      expect(status.sizeBytes).toBeGreaterThan(8);

      // Second read hits cache with 0 additional fetch calls
      const hitEvents: boolean[] = [];
      const bytes2 = await fetchPiperAssetWithCache(PIPER_XIAOYA_MODEL_PATH, {
        asset: "model",
        fetchImpl: fetchMock as unknown as typeof fetch,
        cacheStorage,
        onProgress: (p) => hitEvents.push(p.fromCache),
      });
      expect(Array.from(bytes2)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(hitEvents).toEqual([true]);

      // Clear cache
      expect(await clearCachedPiperModel(cacheStorage)).toBe(true);
      const afterClear = await getCachedPiperModelStatus(cacheStorage);
      expect(afterClear.cached).toBe(false);
    });

    it("主源 HuggingFace 下载失败时自动切换国内镜像 hf-mirror.com", async () => {
      const cacheStorage = createMemoryCacheStorage();
      const attemptedUrls: string[] = [];

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        attemptedUrls.push(url);
        if (url.startsWith(PIPER_PRIMARY_MODEL_BASE_URL)) {
          return new Response("Service Unavailable", { status: 503 });
        }
        return new Response(new Uint8Array([9, 8, 7]), {
          status: 200,
          headers: { "Content-Length": "3" },
        });
      });

      const bytes = await fetchPiperAssetWithCache(PIPER_XIAOYA_MODEL_PATH, {
        asset: "model",
        fetchImpl: fetchMock as unknown as typeof fetch,
        cacheStorage,
      });

      expect(Array.from(bytes)).toEqual([9, 8, 7]);
      expect(attemptedUrls[0]).toContain("huggingface.co");
      expect(attemptedUrls[1]).toContain("hf-mirror.com");
    });

    it("主源挂起超过单源连接超时后自动中止并切换国内镜像 hf-mirror.com 完成加载", async () => {
      const cacheStorage = createMemoryCacheStorage();
      const attemptedUrls: string[] = [];
      let primaryAborted = false;

      const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        attemptedUrls.push(url);
        if (url.startsWith(PIPER_PRIMARY_MODEL_BASE_URL)) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              primaryAborted = true;
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }
        return Promise.resolve(
          new Response(new Uint8Array([4, 5, 6]), {
            status: 200,
            headers: { "Content-Length": "3" },
          }),
        );
      });

      const bytes = await fetchPiperAssetWithCache(PIPER_XIAOYA_MODEL_PATH, {
        asset: "model",
        connectTimeoutMs: 25,
        fetchImpl: fetchMock as unknown as typeof fetch,
        cacheStorage,
      });

      expect(primaryAborted).toBe(true);
      expect(Array.from(bytes)).toEqual([4, 5, 6]);
      expect(attemptedUrls[0]).toContain("huggingface.co");
      expect(attemptedUrls[1]).toContain("hf-mirror.com");
    });

    it("外部 signal 主动取消时立即中止在途 fetch、不回退镜像且不写损坏缓存", async () => {
      const cacheStorage = createMemoryCacheStorage();
      const controller = new AbortController();
      let capturedSignal: AbortSignal | undefined;
      let fetchStartedResolve!: () => void;
      const fetchStarted = new Promise<void>((r) => {
        fetchStartedResolve = r;
      });

      const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        fetchStartedResolve();
        return new Promise<Response>((_resolve, reject) => {
          capturedSignal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      });

      const downloadPromise = fetchPiperAssetWithCache(PIPER_XIAOYA_MODEL_PATH, {
        asset: "model",
        signal: controller.signal,
        connectTimeoutMs: 5_000,
        fetchImpl: fetchMock as unknown as typeof fetch,
        cacheStorage,
      });

      await fetchStarted;
      expect(capturedSignal?.aborted).toBe(false);
      controller.abort();

      await expect(downloadPromise).rejects.toMatchObject({ name: "AbortError" });
      expect(capturedSignal?.aborted).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const status = await getCachedPiperModelStatus(cacheStorage);
      expect(status.cached).toBe(false);
    });
  });

  describe("3. Piper Worker 合成、流式播放队列控制与自动回退 speechSynthesis", () => {
    it("支持 Piper Worker 下载进度、音频分块播放、暂停/继续、停止与语速切换", () => {
      const worker = new MockPiperWorker();
      const players: MockAudioChunkPlayer[] = [];

      const service = new TtsService({
        createWorker: () => worker,
        createAudioPlayer: (cb) => {
          const player = new MockAudioChunkPlayer(cb);
          players.push(player);
          return player;
        },
        isPiperSupported: () => true,
        isBrowserSpeechSupported: () => false,
        getEnginePreference: () => "piper",
        getCustomBaseUrl: () => undefined,
      });

      const snapshots: TtsPlaybackSnapshot[] = [];
      let ended = false;
      service.speak("勾股定理是平面几何的基本定理。", 1.25, {
        onStateChange: (s) => snapshots.push(s),
        onEnd: () => {
          ended = true;
        },
      });

      const firstPlayer = players[0];
      expect(firstPlayer).toBeDefined();

      // Verify synthesize message sent with rate 1.25
      expect(worker.posted).toHaveLength(1);
      const req = worker.posted[0];
      expect(req.type).toBe("synthesize");
      if (req.type === "synthesize") {
        expect(req.rate).toBe(1.25);
        // Simulate model download progress
        worker.emit({
          type: "progress",
          requestId: req.requestId,
          progress: { loaded: 45, total: 100, percent: 45, asset: "model", fromCache: false },
        });
        expect(snapshots.at(-1)).toMatchObject({
          engine: "piper",
          status: "loading",
          progress: 45,
        });

        // Simulate audio chunk arrival -> transitions to speaking
        worker.emit({
          type: "chunk",
          requestId: req.requestId,
          audio: new Float32Array([0.1, -0.1, 0.2]),
          sampleRate: 22050,
          sentenceIndex: 0,
          totalSentences: 1,
        });
        expect(firstPlayer.chunks).toHaveLength(1);
        expect(snapshots.at(-1)).toMatchObject({ engine: "piper", status: "speaking" });

        // Pause & resume
        service.pause();
        expect(firstPlayer.paused).toBe(true);
        expect(snapshots.at(-1)?.status).toBe("paused");

        service.resume();
        expect(firstPlayer.paused).toBe(false);
        expect(snapshots.at(-1)?.status).toBe("speaking");

        // Complete stream and drain
        worker.emit({ type: "done", requestId: req.requestId });
        expect(firstPlayer.finished).toBe(true);
        firstPlayer.triggerDrained();
        expect(ended).toBe(true);
        expect(snapshots.at(-1)?.status).toBe("idle");
      }

      // Start again and stop mid-flight -> sends cancel to worker and stops audio player
      service.speak("第二段朗读文本。", 0.8);
      const secondPlayer = players[1];
      service.stop();
      expect(worker.posted.some((m) => m.type === "cancel")).toBe(true);
      expect(secondPlayer?.stopped).toBe(true);
    });

    it("Piper 模型下载或推理失败时自动无缝回退到 window.speechSynthesis", () => {
      const worker = new MockPiperWorker();
      const spokenUtterances: Array<{ text: string; lang: string; rate: number }> = [];
      const cancelMock = vi.fn();

      class FakeUtterance {
        text: string;
        lang = "";
        rate = 1;
        voice: unknown = null;
        onstart: (() => void) | null = null;
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onpause: (() => void) | null = null;
        onresume: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      }

      globalThis.SpeechSynthesisUtterance =
        FakeUtterance as unknown as typeof SpeechSynthesisUtterance;
      globalThis.window = {
        speechSynthesis: {
          cancel: cancelMock,
          getVoices: () => [],
          speak: (u: FakeUtterance) => {
            spokenUtterances.push({ text: u.text, lang: u.lang, rate: u.rate });
            u.onstart?.();
          },
          pause: vi.fn(),
          resume: vi.fn(),
        },
      } as unknown as Window & typeof globalThis;

      const service = new TtsService({
        createWorker: () => worker,
        createAudioPlayer: (cb) => new MockAudioChunkPlayer(cb),
        isPiperSupported: () => true,
        isBrowserSpeechSupported: () => true,
        getEnginePreference: () => "piper",
        getCustomBaseUrl: () => undefined,
      });

      const snapshots: TtsPlaybackSnapshot[] = [];
      service.speak("离线环境下自动回退系统语音。", 1, {
        onStateChange: (s) => snapshots.push(s),
      });

      const req = worker.posted[0];
      expect(req.type).toBe("synthesize");
      if (req.type === "synthesize") {
        // Trigger worker download failure
        worker.emit({
          type: "error",
          requestId: req.requestId,
          message: "Network offline",
        });
      }

      expect(worker.terminated).toBe(true);
      expect(spokenUtterances).toHaveLength(1);
      expect(spokenUtterances[0]).toEqual({
        text: "离线环境下自动回退系统语音。",
        lang: "zh-CN",
        rate: 1,
      });
      expect(snapshots.at(-1)).toMatchObject({
        engine: "browser",
        status: "speaking",
        fallbackReason: "Network offline",
      });
    });

    it("纯英文文本或 Piper 环境不可用时直接走 window.speechSynthesis，不启动 Worker", () => {
      const createWorkerSpy = vi.fn(() => new MockPiperWorker());
      const spoken: string[] = [];

      class FakeUtterance {
        text: string;
        lang = "";
        rate = 1;
        constructor(text: string) {
          this.text = text;
        }
      }

      globalThis.SpeechSynthesisUtterance =
        FakeUtterance as unknown as typeof SpeechSynthesisUtterance;
      globalThis.window = {
        speechSynthesis: {
          cancel: vi.fn(),
          getVoices: () => [],
          speak: (u: FakeUtterance) => spoken.push(`${u.lang}:${u.text}`),
        },
      } as unknown as Window & typeof globalThis;

      const service = new TtsService({
        createWorker: createWorkerSpy,
        isPiperSupported: () => true,
        isBrowserSpeechSupported: () => true,
        getEnginePreference: () => "piper",
      });

      service.speak("The Pythagorean theorem relates three sides of a right triangle.", 1);
      expect(createWorkerSpy).not.toHaveBeenCalled();
      expect(spoken).toEqual([
        "en-US:The Pythagorean theorem relates three sides of a right triangle.",
      ]);
    });
  });
});
