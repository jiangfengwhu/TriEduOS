import { useCallback, useEffect, useRef, useState } from "react";
import type { Locale } from "../../shared/types";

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
    default:
      return isEn
        ? "Voice input encountered an issue. Please try again or type your question."
        : "语音识别暂时出现异常，请重试或直接输入文字提问。";
  }
}

export interface UseSpeechRecognitionOptions {
  locale?: Locale;
  disabled?: boolean;
  continuous?: boolean;
  interimResults?: boolean;
  onFinalTranscript?: (transcript: string) => void;
  onStart?: () => void;
}

export interface UseSpeechRecognitionReturn {
  isSupported: boolean;
  unsupportedReason: SpeechRecognitionUnsupportedReason;
  unsupportedMessage: string | null;
  isListening: boolean;
  interimTranscript: string;
  error: string | null;
  start: () => void;
  stop: () => void;
  toggle: () => void;
  clearError: () => void;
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
  } = options;

  const { isSupported, unsupportedReason } = getSpeechRecognitionSupportInfo();
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const onFinalTranscriptRef = useRef(onFinalTranscript);
  onFinalTranscriptRef.current = onFinalTranscript;
  const onStartRef = useRef(onStart);
  onStartRef.current = onStart;
  const localeRef = useRef<Locale>(locale);
  localeRef.current = locale;

  const stop = useCallback(() => {
    const rec = recognitionRef.current;
    if (rec) {
      try {
        rec.stop();
      } catch {
        // 忽略重复停止异常
      }
    }
    setIsListening(false);
    setInterimTranscript("");
  }, []);

  const start = useCallback(() => {
    if (disabled) return;
    const support = getSpeechRecognitionSupportInfo();
    if (!support.isSupported) {
      setError(getSpeechRecognitionUnsupportedMessage(support.unsupportedReason, localeRef.current));
      return;
    }

    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      setError(getSpeechRecognitionUnsupportedMessage("unsupported_browser", localeRef.current));
      return;
    }

    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        // 忽略旧实例中止异常
      }
      recognitionRef.current = null;
    }

    try {
      const rec = new Ctor();
      rec.lang = resolveSpeechRecognitionLang(localeRef.current);
      rec.continuous = continuous;
      rec.interimResults = interimResults;

      rec.onstart = () => {
        setError(null);
        setInterimTranscript("");
        setIsListening(true);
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
          setIsListening(false);
          setInterimTranscript("");
          return;
        }
        setError(mapSpeechRecognitionError(event.error, localeRef.current));
        setIsListening(false);
        setInterimTranscript("");
      };

      rec.onend = () => {
        if (recognitionRef.current === rec) {
          recognitionRef.current = null;
        }
        setIsListening(false);
        setInterimTranscript("");
      };

      recognitionRef.current = rec;
      setError(null);
      rec.start();
    } catch {
      recognitionRef.current = null;
      setIsListening(false);
      setInterimTranscript("");
      setError(mapSpeechRecognitionError("unknown", localeRef.current));
    }
  }, [continuous, disabled, interimResults]);

  const toggle = useCallback(() => {
    if (isListening) {
      stop();
    } else {
      start();
    }
  }, [isListening, start, stop]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  useEffect(() => {
    if (disabled && isListening) {
      stop();
    }
  }, [disabled, isListening, stop]);

  useEffect(() => {
    return () => {
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      if (rec) {
        try {
          rec.abort();
        } catch {
          // 忽略卸载清理异常
        }
      }
    };
  }, []);

  return {
    isSupported,
    unsupportedReason,
    unsupportedMessage: isSupported
      ? null
      : getSpeechRecognitionUnsupportedMessage(unsupportedReason, locale),
    isListening,
    interimTranscript,
    error,
    start,
    stop,
    toggle,
    clearError,
  };
}
