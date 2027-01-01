import type { Locale } from "../../../shared/types";
import type { SttActiveEngine, SttEnginePreference } from "../stt-preference";

export type { SttActiveEngine, SttEnginePreference };

export type SttSessionStatus =
  | "idle"
  | "loading_model"
  | "requesting_mic"
  | "listening"
  | "finishing"
  | "error";

export type TinyAsrLanguageModelKey = "zh" | "en";

export type TinyAsrCacheBackend = "cache-api" | "opfs" | "indexeddb" | "none";

export interface TinyAsrLoadProgress {
  stage: "checking_cache" | "downloading" | "decompressing" | "initializing" | "ready";
  file?: string;
  loadedBytes: number;
  totalBytes: number;
  /** 0 - 100 */
  percent: number;
  fromCache?: boolean;
}

export interface TinyAsrWasmCapabilities {
  simd128: boolean;
  relaxedSimd: boolean;
  threads: boolean;
  selectedWasmFile: "tinyasr-relaxed.wasm" | "tinyasr.wasm";
}

export interface TinyAsrRuntimeConfig {
  /** 模型文件（zh.tzf.gz / en-ru-uk.tzf.gz / silero_vad.onnx.gz）首选拉取基础地址 */
  modelBaseUrl: string;
  /** WASM 二进制（tinyasr-relaxed.wasm / tinyasr.wasm）首选拉取基础地址 */
  wasmBaseUrl: string;
  /** 缓存命名空间版本 */
  cacheVersion: string;
  /** 模型文件国内镜像回退基础地址列表 */
  modelFallbackBaseUrls?: string[];
  /** WASM 二进制国内镜像回退基础地址列表 */
  wasmFallbackBaseUrls?: string[];
  /** 单个镜像源的连接/首包超时（毫秒） */
  sourceConnectTimeoutMs?: number;
}

export interface TinyAsrCacheEntryInfo {
  key: string;
  sizeBytes: number;
  updatedAt?: number;
}

export interface TinyAsrCacheStatus {
  backend: TinyAsrCacheBackend;
  entries: TinyAsrCacheEntryInfo[];
  totalBytes: number;
}

export type TinyAsrErrorCode =
  | "not-allowed"
  | "audio-capture"
  | "insecure-context"
  | "wasm-unsupported"
  | "model-download-failed"
  | "worker-init-failed"
  | "recognition-failed";

export class TinyAsrError extends Error {
  readonly code: TinyAsrErrorCode;
  readonly recoverableWithBrowserFallback: boolean;

  constructor(
    code: TinyAsrErrorCode,
    message: string,
    recoverableWithBrowserFallback = true,
  ) {
    super(message);
    this.name = "TinyAsrError";
    this.code = code;
    this.recoverableWithBrowserFallback = recoverableWithBrowserFallback;
  }
}

export interface TinyAsrWorkerInitPayload {
  type: "init";
  requestId: number;
  locale: Locale;
  modelKey: TinyAsrLanguageModelKey;
  modelUrl: string;
  vadUrl: string;
  wasmUrl: string;
  modelUrls?: string[];
  vadUrls?: string[];
  wasmUrls?: string[];
  sourceConnectTimeoutMs?: number;
  modelCacheKey: string;
  vadCacheKey: string;
  wasmCacheKey: string;
  expectedModelBytes: number;
  expectedVadBytes: number;
  expectedWasmBytes: number;
}

export interface TinyAsrWorkerStartPayload {
  type: "start";
  requestId: number;
}

export interface TinyAsrWorkerPushPayload {
  type: "push";
  pcm: Float32Array;
}

export interface TinyAsrWorkerFinishPayload {
  type: "finish";
  requestId: number;
}

export interface TinyAsrWorkerCancelPayload {
  type: "cancel";
}

export interface TinyAsrWorkerDisposePayload {
  type: "dispose";
}

export type TinyAsrWorkerInMessage =
  | TinyAsrWorkerInitPayload
  | TinyAsrWorkerStartPayload
  | TinyAsrWorkerPushPayload
  | TinyAsrWorkerFinishPayload
  | TinyAsrWorkerCancelPayload
  | TinyAsrWorkerDisposePayload;

export type TinyAsrWorkerOutMessage =
  | {
      type: "progress";
      progress: TinyAsrLoadProgress;
    }
  | {
      type: "ready";
      requestId: number;
      modelKey: TinyAsrLanguageModelKey;
      wasmFile: string;
    }
  | {
      type: "started";
      requestId: number;
    }
  | {
      type: "partial";
      text: string;
    }
  | {
      type: "final";
      text: string;
    }
  | {
      type: "finished";
      requestId: number;
      text: string;
    }
  | {
      type: "error";
      requestId?: number;
      code: TinyAsrErrorCode;
      message: string;
    };
