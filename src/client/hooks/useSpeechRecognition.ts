import { useCallback, useEffect, useRef, useState } from "react";
import type { Locale } from "../../shared/types";
import { isAbortLikeError } from "../lib/abort";
import { reportClientError } from "../lib/errorReporter";
import {
  getTinyAsrSupportInfo,
  readSttEnginePreference,
  STT_ENGINE_PREFERENCE_CHANGE_EVENT,
  writeSttEnginePreference,
  type SttActiveEngine,
  type SttEnginePreference,
} from "../lib/stt-preference";
import type {
  SttSessionStatus,
  TinyAsrError,
  TinyAsrLoadProgress,
} from "../lib/tinyasr/types";
import type { TinyAsrClient } from "../lib/tinyasr/engine";

export type { SttActiveEngine, SttEnginePreference, SttSessionStatus, TinyAsrLoadProgress };

export interface BrowserSpeechRecognitionAlternative {
  readonly transcript: string;
  readonly confidence?: number;
}

export interface BrowserSpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: BrowserSpeechRecognitionAlternative | undefined;
}

export interface BrowserSpeechRecognitionResultList {
  readonly length: number;
  readonly [index: number]: BrowserSpeechRecognitionResult | undefined;
}

export interface BrowserSpeechRecognitionEvent {
  readonly resultIndex: number;
  readonly results: BrowserSpeechRecognitionResultList;
}

export interface BrowserSpeechRecognitionErrorEvent {
  readonly error: string;
  readonly message?: string;
}

export interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives?: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

type SpeechRecognitionWindow = Window & {
  SpeechRecognition?: BrowserSpeechRecognitionConstructor;
  webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
};

export type SpeechRecognitionUnsupportedReason = "unsupported_browser" | "insecure_context" | null;

export function getSpeechRecognitionConstructor(): BrowserSpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const win = window as SpeechRecognitionWindow;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function getSpeechRecognitionSupportInfo(): {
  isSupported: boolean;
  unsupportedReason: SpeechRecognitionUnsupportedReason;
} {
  if (typeof window === "undefined") {
    return { isSupported: false, unsupportedReason: "unsupported_browser" };
  }
  const ctor = getSpeechRecognitionConstructor();
  if (!ctor) {
    return { isSupported: false, unsupportedReason: "unsupported_browser" };
  }
  if (window.isSecureContext === false) {
    return { isSupported: false, unsupportedReason: "insecure_context" };
  }
  return { isSupported: true, unsupportedReason: null };
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionSupportInfo().isSupported;
}

export function getVoiceDictationSupportInfo(): {
  isSupported: boolean;
  isTinyAsrAvailable: boolean;
  isBrowserSpeechAvailable: boolean;
  unsupportedReason: SpeechRecognitionUnsupportedReason;
} {
  const browser = getSpeechRecognitionSupportInfo();
  const tinyAsr = getTinyAsrSupportInfo();
  const isSupported = tinyAsr.isSupported || browser.isSupported;
  let unsupportedReason: SpeechRecognitionUnsupportedReason = null;
  if (!isSupported) {
    if (tinyAsr.reason === "insecure_context" || browser.unsupportedReason === "insecure_context") {
      unsupportedReason = "insecure_context";
    } else {
      unsupportedReason = "unsupported_browser";
    }
  }
  return {
    isSupported,
    isTinyAsrAvailable: tinyAsr.isSupported,
    isBrowserSpeechAvailable: browser.isSupported,
    unsupportedReason,
  };
}

export function resolveSpeechRecognitionLang(locale: Locale = "zh-CN"): "zh-CN" | "en-US" {
  return locale === "en" ? "en-US" : "zh-CN";
}

export function getSpeechRecognitionUnsupportedMessage(
  reason: SpeechRecognitionUnsupportedReason,
  locale: Locale = "zh-CN",
): string {
  const isEn = locale === "en";
  if (reason === "insecure_context") {
    return isEn
      ? "Voice input requires a secure HTTPS connection. You can still type or upload an image."
      : "语音输入需要在 HTTPS 安全连接下使用，你仍可直接打字或拍照上传题目。";
  }
  return isEn
    ? "Your browser does not support voice dictation yet (try Chrome or Edge). You can still type or upload an image."
    : "当前浏览器暂不支持语音口述输入（推荐使用 Chrome / Edge），你仍可直接打字或拍照上传题目。";
}

export function mapSpeechRecognitionError(errorCode: string, locale: Locale = "zh-CN"): string {
  const isEn = locale === "en";
  switch (errorCode) {
    case "not-allowed":
    case "service-not-allowed":
      return isEn
        ? "Microphone permission was denied. Please allow microphone access in your browser settings."
        : "未获得麦克风权限，请在浏览器地址栏允许麦克风访问后再试。";
    case "audio-capture":
      return isEn
        ? "No available microphone was detected on this device."
        : "未检测到可用的麦克风设备，请检查设备连接。";
    case "no-speech":
      return isEn
        ? "No speech was heard. Please try speaking closer to the microphone."
        : "没有听到清晰的声音，请靠近麦克风再试一次。";
    case "network":
      return isEn
        ? "Voice recognition network is temporarily unavailable. Please check your connection."
        : "语音识别服务暂时连接不稳定，请稍后重试或改用文字输入。";
    case "insecure-context":
      return getSpeechRecognitionUnsupportedMessage("insecure_context", locale);
    case "wasm-unsupported":
      return isEn
        ? "This device does not support WebAssembly SIMD required by local TinyASR."
        : "当前设备暂不支持本地 TinyASR 所需的 WebAssembly SIMD，请切换浏览器原生语音或直接打字。";
    case "model-download-failed":
      return isEn
        ? "Unable to download the local TinyASR speech model. Check your network or switch to Browser Voice."
        : "本地 TinyASR 语音模型首次下载失败，请检查网络连接或切换为浏览器原生识别。";
    case "worker-init-failed":
      return isEn
        ? "Local TinyASR engine failed to initialize. Please retry or switch to Browser Voice."
        : "本地 TinyASR 语音引擎初始化失败，请重试或切换为浏览器原生识别。";
    default:
      return isEn
        ? "Voice input encountered an issue. Please try again or type your question."
        : "语音识别暂时出现异常，请重试或直接输入文字提问。";
  }
}

export interface LazyTinyAsrModule {
  getSharedTinyAsrClient: () => TinyAsrClient;
}

export interface UseSpeechRecognitionOptions {
  locale?: Locale;
  disabled?: boolean;
  continuous?: boolean;
  interimResults?: boolean;
  onFinalTranscript?: (transcript: string) => void;
  onStart?: () => void;
  /** 仅用于测试注入，生产环境按需动态 import("../lib/tinyasr") */
  loadTinyAsrModule?: () => Promise<LazyTinyAsrModule>;
}

export interface UseSpeechRecognitionReturn {
  isSupported: boolean;
  isTinyAsrAvailable: boolean;
  isBrowserSpeechAvailable: boolean;
  unsupportedReason: SpeechRecognitionUnsupportedReason;
  unsupportedMessage: string | null;
  status: SttSessionStatus;
  isListening: boolean;
  isLoadingModel: boolean;
  loadProgress: TinyAsrLoadProgress | null;
  enginePreference: SttEnginePreference;
  setEnginePreference: (preference: SttEnginePreference) => void;
  activeEngine: SttActiveEngine | null;
  interimTranscript: string;
  fallbackNotice: string | null;
  error: string | null;
  start: () => void;
  stop: () => void;
  cancel: () => void;
  toggle: () => void;
  clearError: () => void;
}

function defaultLoadTinyAsrModule(): Promise<LazyTinyAsrModule> {
  return import("../lib/tinyasr");
}

function isTinyAsrErrorLike(err: unknown): err is TinyAsrError {
  return (
    Boolean(err) &&
    typeof err === "object" &&
    "code" in (err as Record<string, unknown>) &&
    typeof (err as { code?: unknown }).code === "string"
  );
}

export function useSpeechRecognition(
  options: UseSpeechRecognitionOptions = {},
): UseSpeechRecognitionReturn {
  const {
    locale = "zh-CN",
    disabled = false,
    continuous = true,
    interimResults = true,
    onFinalTranscript,
    onStart,
    loadTinyAsrModule = defaultLoadTinyAsrModule,
  } = options;

  const supportInfo = getVoiceDictationSupportInfo();
  const [enginePreference, setEnginePreferenceState] = useState<SttEnginePreference>(() =>
    readSttEnginePreference(),
  );
  const [status, setStatus] = useState<SttSessionStatus>("idle");
  const [activeEngine, setActiveEngine] = useState<SttActiveEngine | null>(null);
  const [loadProgress, setLoadProgress] = useState<TinyAsrLoadProgress | null>(null);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const tinyAsrClientRef = useRef<TinyAsrClient | null>(null);
  const activeEngineRef = useRef<SttActiveEngine | null>(null);
  const sessionTokenRef = useRef(0);
  const onFinalTranscriptRef = useRef(onFinalTranscript);
  onFinalTranscriptRef.current = onFinalTranscript;
  const onStartRef = useRef(onStart);
  onStartRef.current = onStart;
  const localeRef = useRef<Locale>(locale);
  localeRef.current = locale;
  const enginePreferenceRef = useRef<SttEnginePreference>(enginePreference);
  enginePreferenceRef.current = enginePreference;
  const loadTinyAsrModuleRef = useRef(loadTinyAsrModule);
  loadTinyAsrModuleRef.current = loadTinyAsrModule;

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<SttEnginePreference>).detail;
      if (detail === "auto" || detail === "tinyasr" || detail === "browser") {
        setEnginePreferenceState(detail);
      }
    };
    window.addEventListener(STT_ENGINE_PREFERENCE_CHANGE_EVENT, handler);
    return () => {
      window.removeEventListener(STT_ENGINE_PREFERENCE_CHANGE_EVENT, handler);
    };
  }, []);

  const setEnginePreference = useCallback((next: SttEnginePreference) => {
    enginePreferenceRef.current = next;
    setEnginePreferenceState(next);
    writeSttEnginePreference(next);
    setFallbackNotice(null);
    setError(null);
  }, []);

  const stopBrowserRecognition = useCallback((abort = false) => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      try {
        if (abort) {
          rec.abort();
        } else {
          rec.stop();
        }
      } catch {
        // 忽略重复停止异常
      }
    }
  }, []);

  const startBrowserRecognition = useCallback(
    (fallbackMessage?: string) => {
      const browserSupport = getSpeechRecognitionSupportInfo();
      if (!browserSupport.isSupported) {
        setStatus("error");
        setActiveEngine(null);
        activeEngineRef.current = null;
        setError(
          getSpeechRecognitionUnsupportedMessage(
            browserSupport.unsupportedReason,
            localeRef.current,
          ),
        );
        return false;
      }

      const Ctor = getSpeechRecognitionConstructor();
      if (!Ctor) {
        setStatus("error");
        setActiveEngine(null);
        activeEngineRef.current = null;
        setError(
          getSpeechRecognitionUnsupportedMessage("unsupported_browser", localeRef.current),
        );
        return false;
      }

      stopBrowserRecognition(true);

      try {
        const rec = new Ctor();
        rec.lang = resolveSpeechRecognitionLang(localeRef.current);
        rec.continuous = continuous;
        rec.interimResults = interimResults;

        rec.onstart = () => {
          setError(null);
          setLoadProgress(null);
          setInterimTranscript("");
          setActiveEngine("browser");
          activeEngineRef.current = "browser";
          setStatus("listening");
          if (fallbackMessage) {
            setFallbackNotice(fallbackMessage);
          }
          onStartRef.current?.();
        };

        rec.onresult = (event: BrowserSpeechRecognitionEvent) => {
          let finalChunk = "";
          let interimChunk = "";
          const startIdx = typeof event.resultIndex === "number" ? event.resultIndex : 0;
          for (let i = startIdx; i < event.results.length; i += 1) {
            const result = event.results[i];
            const text = result?.[0]?.transcript ?? "";
            if (!text) continue;
            if (result?.isFinal) {
              finalChunk += text;
            } else {
              interimChunk += text;
            }
          }
          setInterimTranscript(interimChunk.trim());
          const cleanFinal = finalChunk.trim();
          if (cleanFinal) {
            onFinalTranscriptRef.current?.(cleanFinal);
          }
        };

        rec.onerror = (event: BrowserSpeechRecognitionErrorEvent) => {
          if (event.error === "aborted") {
            setStatus("idle");
            setInterimTranscript("");
            return;
          }
          setError(mapSpeechRecognitionError(event.error, localeRef.current));
          setStatus("error");
          setInterimTranscript("");
        };

        rec.onend = () => {
          if (recognitionRef.current === rec) {
            recognitionRef.current = null;
          }
          if (activeEngineRef.current === "browser") {
            setStatus((prev) => (prev === "error" ? prev : "idle"));
            setInterimTranscript("");
          }
        };

        recognitionRef.current = rec;
        activeEngineRef.current = "browser";
        setActiveEngine("browser");
        setError(null);
        setStatus("requesting_mic");
        rec.start();
        return true;
      } catch {
        recognitionRef.current = null;
        activeEngineRef.current = null;
        setActiveEngine(null);
        setStatus("error");
        setInterimTranscript("");
        setError(mapSpeechRecognitionError("unknown", localeRef.current));
        return false;
      }
    },
    [continuous, interimResults, stopBrowserRecognition],
  );

  const cancel = useCallback(() => {
    sessionTokenRef.current += 1;
    stopBrowserRecognition(true);
    const client = tinyAsrClientRef.current;
    if (client) {
      void client.cancel().catch(() => {});
    }
    activeEngineRef.current = null;
    setActiveEngine(null);
    setLoadProgress(null);
    setInterimTranscript("");
    setStatus("idle");
  }, [stopBrowserRecognition]);

  const stop = useCallback(() => {
    if (activeEngineRef.current === "tinyasr" && tinyAsrClientRef.current) {
      const client = tinyAsrClientRef.current;
      setStatus("finishing");
      void client
        .stop()
        .catch(() => "")
        .finally(() => {
          setStatus("idle");
          setInterimTranscript("");
          setLoadProgress(null);
        });
      return;
    }

    stopBrowserRecognition(false);
    setStatus("idle");
    setInterimTranscript("");
  }, [stopBrowserRecognition]);

  const startTinyAsrRecognition = useCallback(
    async (allowBrowserFallback: boolean) => {
      const runToken = ++sessionTokenRef.current;
      setError(null);
      setFallbackNotice(null);
      setInterimTranscript("");
      setActiveEngine("tinyasr");
      activeEngineRef.current = "tinyasr";
      setStatus("loading_model");
      setLoadProgress({
        stage: "checking_cache",
        loadedBytes: 0,
        totalBytes: 1,
        percent: 2,
      });

      try {
        const mod = await loadTinyAsrModuleRef.current();
        if (runToken !== sessionTokenRef.current) return;
        const client = mod.getSharedTinyAsrClient();
        tinyAsrClientRef.current = client;

        await client.start(localeRef.current, {
          onProgress: (progress) => {
            if (runToken !== sessionTokenRef.current) return;
            setLoadProgress(progress);
            if (progress.stage !== "ready") {
              setStatus("loading_model");
            }
          },
          onMicRequesting: () => {
            if (runToken !== sessionTokenRef.current) return;
            setLoadProgress(null);
            setStatus("requesting_mic");
          },
          onListening: () => {
            if (runToken !== sessionTokenRef.current) return;
            setLoadProgress(null);
            setStatus("listening");
            onStartRef.current?.();
          },
          onPartialTranscript: (text) => {
            if (runToken !== sessionTokenRef.current) return;
            setInterimTranscript(text.trim());
          },
          onFinalTranscript: (text) => {
            if (runToken !== sessionTokenRef.current) return;
            setInterimTranscript("");
            const clean = text.trim();
            if (clean) {
              onFinalTranscriptRef.current?.(clean);
            }
          },
          onError: (tinyErr) => {
            if (runToken !== sessionTokenRef.current) return;
            reportClientError({
              error: tinyErr,
              errorType: "TinyAsrSessionError",
              message: tinyErr.message || `TinyASR recognition error (${tinyErr.code})`,
              metadata: {
                scope: "tinyasr",
                stage: "recognition-session",
                code: tinyErr.code,
                fallback: "none",
              },
            });
            setError(mapSpeechRecognitionError(tinyErr.code, localeRef.current));
            setStatus("error");
            setInterimTranscript("");
            setLoadProgress(null);
          },
        });
      } catch (err) {
        if (runToken !== sessionTokenRef.current || isAbortLikeError(err)) return;
        const code = isTinyAsrErrorLike(err) ? err.code : "worker-init-failed";
        const recoverable = isTinyAsrErrorLike(err)
          ? err.recoverableWithBrowserFallback
          : true;
        const canFallbackToBrowser =
          allowBrowserFallback && recoverable && isSpeechRecognitionSupported();

        reportClientError({
          error: err,
          errorType: "TinyAsrFallbackError",
          message: err instanceof Error ? err.message : `TinyASR start failed (${code})`,
          metadata: {
            scope: "tinyasr",
            stage: "start-fallback",
            code,
            fallback: canFallbackToBrowser ? "browser-speech" : "none",
          },
        });

        setLoadProgress(null);

        if (canFallbackToBrowser) {
          const notice =
            localeRef.current === "en"
              ? "Local TinyASR is unavailable right now — automatically switched to Browser Voice."
              : "本地 TinyASR 暂不可用，已自动切换为浏览器原生语音识别。";
          const started = startBrowserRecognition(notice);
          if (started) return;
        }

        activeEngineRef.current = null;
        setActiveEngine(null);
        setStatus("error");
        setError(mapSpeechRecognitionError(code, localeRef.current));
      }
    },
    [startBrowserRecognition],
  );

  const start = useCallback(() => {
    if (disabled) return;
    const support = getVoiceDictationSupportInfo();
    if (!support.isSupported) {
      setStatus("error");
      setError(
        getSpeechRecognitionUnsupportedMessage(support.unsupportedReason, localeRef.current),
      );
      return;
    }

    const pref = enginePreferenceRef.current;
    if (pref === "browser") {
      if (support.isBrowserSpeechAvailable) {
        startBrowserRecognition();
      } else if (support.isTinyAsrAvailable) {
        void startTinyAsrRecognition(false);
      } else {
        setStatus("error");
        setError(
          getSpeechRecognitionUnsupportedMessage(support.unsupportedReason, localeRef.current),
        );
      }
      return;
    }

    if (pref === "tinyasr") {
      if (support.isTinyAsrAvailable) {
        void startTinyAsrRecognition(false);
      } else if (support.isBrowserSpeechAvailable) {
        const notice =
          localeRef.current === "en"
            ? "Local TinyASR is not supported on this browser — using Browser Voice."
            : "当前浏览器暂不支持本地 TinyASR，已切换为浏览器原生语音识别。";
        startBrowserRecognition(notice);
      } else {
        setStatus("error");
        setError(
          getSpeechRecognitionUnsupportedMessage(support.unsupportedReason, localeRef.current),
        );
      }
      return;
    }

    // auto 模式：优先本地 TinyASR，失败自动降级至浏览器原生 SpeechRecognition
    if (support.isTinyAsrAvailable) {
      void startTinyAsrRecognition(true);
    } else {
      startBrowserRecognition();
    }
  }, [disabled, startBrowserRecognition, startTinyAsrRecognition]);

  const isListening = status === "listening";
  const isLoadingModel = status === "loading_model" || status === "requesting_mic";

  const toggle = useCallback(() => {
    if (status === "listening") {
      stop();
    } else if (status === "loading_model" || status === "requesting_mic" || status === "finishing") {
      cancel();
    } else {
      start();
    }
  }, [cancel, start, status, stop]);

  const clearError = useCallback(() => {
    setError(null);
    setFallbackNotice(null);
    setStatus((prev) => (prev === "error" ? "idle" : prev));
  }, []);

  useEffect(() => {
    if (disabled && (isListening || isLoadingModel)) {
      cancel();
    }
  }, [cancel, disabled, isListening, isLoadingModel]);

  useEffect(() => {
    return () => {
      sessionTokenRef.current += 1;
      stopBrowserRecognition(true);
      const client = tinyAsrClientRef.current;
      if (client) {
        void client.cancel().catch(() => {});
      }
    };
  }, [stopBrowserRecognition]);

  return {
    isSupported: supportInfo.isSupported,
    isTinyAsrAvailable: supportInfo.isTinyAsrAvailable,
    isBrowserSpeechAvailable: supportInfo.isBrowserSpeechAvailable,
    unsupportedReason: supportInfo.unsupportedReason,
    unsupportedMessage: supportInfo.isSupported
      ? null
      : getSpeechRecognitionUnsupportedMessage(supportInfo.unsupportedReason, locale),
    status,
    isListening,
    isLoadingModel,
    loadProgress,
    enginePreference,
    setEnginePreference,
    activeEngine,
    interimTranscript,
    fallbackNotice,
    error,
    start,
    stop,
    cancel,
    toggle,
    clearError,
  };
}
