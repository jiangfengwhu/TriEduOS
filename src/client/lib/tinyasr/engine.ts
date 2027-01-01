import type { Locale } from "../../../shared/types";
import { reportClientError } from "../errorReporter";
import { startPcmMicrophoneCapture, type PcmCaptureSession, type StartPcmCaptureOptions } from "./audio-capture";
import {
  buildTinyAsrAssetUrls,
  detectTinyAsrWasmCapabilities,
  resolveTinyAsrRuntimeConfig,
} from "./config";
import {
  TinyAsrError,
  type TinyAsrLanguageModelKey,
  type TinyAsrLoadProgress,
  type TinyAsrRuntimeConfig,
  type TinyAsrWorkerInMessage,
  type TinyAsrWorkerOutMessage,
} from "./types";

export interface TinyAsrWorkerLike {
  onmessage: ((event: MessageEvent<TinyAsrWorkerOutMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage: (message: TinyAsrWorkerInMessage, transfer?: Transferable[]) => void;
  terminate: () => void;
}

export interface TinyAsrSessionCallbacks {
  onProgress?: (progress: TinyAsrLoadProgress) => void;
  onMicRequesting?: () => void;
  onListening?: () => void;
  onPartialTranscript?: (text: string) => void;
  onFinalTranscript?: (text: string) => void;
  onError?: (err: TinyAsrError) => void;
}

export interface TinyAsrClientDependencies {
  createWorker?: () => TinyAsrWorkerLike;
  startMicCapture?: (options: StartPcmCaptureOptions) => Promise<PcmCaptureSession>;
  config?: Partial<TinyAsrRuntimeConfig>;
}

function defaultCreateWorker(): TinyAsrWorkerLike {
  return new Worker(new URL("./tinyasr.worker.ts", import.meta.url), {
    type: "module",
  }) as unknown as TinyAsrWorkerLike;
}

export class TinyAsrClient {
  private readonly createWorkerFn: () => TinyAsrWorkerLike;
  private readonly startMicCaptureFn: (options: StartPcmCaptureOptions) => Promise<PcmCaptureSession>;
  private readonly runtimeConfig: TinyAsrRuntimeConfig;

  private worker: TinyAsrWorkerLike | null = null;
  private loadedModelKey: TinyAsrLanguageModelKey | null = null;
  private captureSession: PcmCaptureSession | null = null;
  private activeCallbacks: TinyAsrSessionCallbacks | null = null;
  private nextRequestId = 1;
  private activeRunToken = 0;
  private pendingRequests = new Map<
    number,
    {
      resolve: (msg: TinyAsrWorkerOutMessage) => void;
      reject: (err: TinyAsrError) => void;
    }
  >();

  constructor(deps: TinyAsrClientDependencies = {}) {
    this.createWorkerFn = deps.createWorker ?? defaultCreateWorker;
    this.startMicCaptureFn = deps.startMicCapture ?? startPcmMicrophoneCapture;
    this.runtimeConfig = resolveTinyAsrRuntimeConfig(deps.config);
  }

  private ensureWorker(): TinyAsrWorkerLike {
    if (this.worker) return this.worker;
    let worker: TinyAsrWorkerLike;
    try {
      worker = this.createWorkerFn();
    } catch (err) {
      const error = new TinyAsrError(
        "worker-init-failed",
        err instanceof Error ? err.message : "Failed to spawn TinyASR Web Worker",
        true,
      );
      reportClientError({
        error: err instanceof Error ? err : error,
        errorType: "TinyAsrWorkerInitError",
        message: error.message,
        metadata: {
          scope: "tinyasr",
          stage: "worker-init",
          code: error.code,
          fallback: "browser-speech",
        },
      });
      throw error;
    }

    worker.onmessage = (event: MessageEvent<TinyAsrWorkerOutMessage>) => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === "progress") {
        this.activeCallbacks?.onProgress?.(msg.progress);
        return;
      }

      if (msg.type === "partial") {
        this.activeCallbacks?.onPartialTranscript?.(msg.text);
        return;
      }

      if (msg.type === "final") {
        this.activeCallbacks?.onFinalTranscript?.(msg.text);
        return;
      }

      if (msg.type === "error") {
        const error = new TinyAsrError(msg.code, msg.message, msg.code !== "not-allowed");
        reportClientError({
          error,
          errorType: "TinyAsrWorkerError",
          message: error.message || "TinyASR Web Worker error",
          metadata: {
            scope: "tinyasr",
            stage: "worker-message",
            code: msg.code,
            fallback: error.recoverableWithBrowserFallback ? "browser-speech" : "none",
          },
        });
        if (typeof msg.requestId === "number" && this.pendingRequests.has(msg.requestId)) {
          const pending = this.pendingRequests.get(msg.requestId);
          this.pendingRequests.delete(msg.requestId);
          pending?.reject(error);
        } else {
          this.activeCallbacks?.onError?.(error);
        }
        return;
      }

      if (
        (msg.type === "ready" || msg.type === "started" || msg.type === "finished") &&
        this.pendingRequests.has(msg.requestId)
      ) {
        const pending = this.pendingRequests.get(msg.requestId);
        this.pendingRequests.delete(msg.requestId);
        pending?.resolve(msg);
      }
    };

    worker.onerror = (event: ErrorEvent) => {
      const error = new TinyAsrError(
        "worker-init-failed",
        event?.message || "TinyASR Web Worker runtime error",
        true,
      );
      reportClientError({
        error: event?.error instanceof Error ? event.error : error,
        errorType: "TinyAsrWorkerRuntimeError",
        message: error.message,
        metadata: {
          scope: "tinyasr",
          stage: "worker-runtime",
          code: error.code,
          fallback: "browser-speech",
        },
      });
      this.rejectAllPending(error);
      this.activeCallbacks?.onError?.(error);
    };

    this.worker = worker;
    return worker;
  }

  private rejectAllPending(error: TinyAsrError): void {
    for (const [, pending] of this.pendingRequests) {
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  private sendRequest(message: TinyAsrWorkerInMessage & { requestId: number }): Promise<TinyAsrWorkerOutMessage> {
    const worker = this.ensureWorker();
    return new Promise<TinyAsrWorkerOutMessage>((resolve, reject) => {
      this.pendingRequests.set(message.requestId, { resolve, reject });
      worker.postMessage(message);
    });
  }

  async ensureLoaded(
    locale: Locale,
    onProgress?: (progress: TinyAsrLoadProgress) => void,
  ): Promise<void> {
    const capabilities = detectTinyAsrWasmCapabilities();
    if (!capabilities.simd128) {
      throw new TinyAsrError(
        "wasm-unsupported",
        "Current browser does not support WebAssembly SIMD128 required by TinyASR",
        true,
      );
    }

    const assets = buildTinyAsrAssetUrls(locale, this.runtimeConfig, capabilities);
    if (this.worker && this.loadedModelKey === assets.modelKey) {
      onProgress?.({
        stage: "ready",
        loadedBytes: 1,
        totalBytes: 1,
        percent: 100,
        fromCache: true,
      });
      return;
    }

    const prevCallbacks = this.activeCallbacks;
    this.activeCallbacks = {
      ...prevCallbacks,
      onProgress: onProgress ?? prevCallbacks?.onProgress,
    };

    const requestId = this.nextRequestId++;
    await this.sendRequest({
      type: "init",
      requestId,
      locale,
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
    this.loadedModelKey = assets.modelKey;
  }

  async start(locale: Locale, callbacks: TinyAsrSessionCallbacks): Promise<void> {
    const runToken = ++this.activeRunToken;
    this.activeCallbacks = callbacks;

    await this.ensureLoaded(locale, callbacks.onProgress);
    if (runToken !== this.activeRunToken) return;

    callbacks.onMicRequesting?.();
    const capture = await this.startMicCaptureFn({
      onPcmChunk: (pcm16k) => {
        if (runToken !== this.activeRunToken || !this.worker) return;
        this.worker.postMessage({ type: "push", pcm: pcm16k }, [pcm16k.buffer]);
      },
      onError: (err) => {
        if (runToken !== this.activeRunToken) return;
        callbacks.onError?.(err);
      },
    });

    if (runToken !== this.activeRunToken) {
      await capture.stop();
      return;
    }
    this.captureSession = capture;

    const requestId = this.nextRequestId++;
    try {
      await this.sendRequest({ type: "start", requestId });
    } catch (err) {
      await this.captureSession?.stop();
      this.captureSession = null;
      throw err;
    }

    if (runToken !== this.activeRunToken) {
      await this.cancel();
      return;
    }
    callbacks.onListening?.();
  }

  async stop(): Promise<string> {
    const capture = this.captureSession;
    this.captureSession = null;
    if (capture) {
      await capture.stop();
    }

    if (!this.worker) return "";
    const requestId = this.nextRequestId++;
    const result = await this.sendRequest({ type: "finish", requestId });
    if (result.type === "finished") {
      return result.text;
    }
    return "";
  }

  async cancel(): Promise<void> {
    this.activeRunToken += 1;
    const capture = this.captureSession;
    this.captureSession = null;
    if (capture) {
      await capture.stop();
    }
    this.rejectAllPending(new TinyAsrError("recognition-failed", "Cancelled", false));
    if (this.worker) {
      try {
        this.worker.postMessage({ type: "cancel" });
      } catch {
        // 忽略取消异常
      }
    }
  }

  async dispose(): Promise<void> {
    await this.cancel();
    if (this.worker) {
      try {
        this.worker.postMessage({ type: "dispose" });
        this.worker.terminate();
      } catch {
        // 忽略销毁异常
      }
      this.worker = null;
      this.loadedModelKey = null;
    }
  }
}

let sharedClient: TinyAsrClient | null = null;

export function createTinyAsrClient(deps?: TinyAsrClientDependencies): TinyAsrClient {
  return new TinyAsrClient(deps);
}

export function getSharedTinyAsrClient(): TinyAsrClient {
  if (!sharedClient) {
    sharedClient = new TinyAsrClient();
  }
  return sharedClient;
}

export async function resetSharedTinyAsrClient(): Promise<void> {
  if (sharedClient) {
    const client = sharedClient;
    sharedClient = null;
    await client.dispose();
  }
}
