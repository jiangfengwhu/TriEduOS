import { useCallback, useEffect, useRef, useState } from "react";
import { detectMessageSourceLocale } from "@/lib/messaging-utils";

export type SpeechRate = 0.8 | 1 | 1.25;
export type SpeechStatus = "idle" | "speaking" | "paused";

export const SPEECH_RATE_OPTIONS: readonly SpeechRate[] = [0.8, 1, 1.25] as const;

export function detectSpeechLang(text: string): "zh-CN" | "en-US" {
  const locale = detectMessageSourceLocale(text);
  return locale === "zh-CN" ? "zh-CN" : "en-US";
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.speechSynthesis !== "undefined" &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

export interface UseSpeechSynthesisReturn {
  isSupported: boolean;
  status: SpeechStatus;
  rate: SpeechRate;
  activeId: string | null;
  setRate: (nextRate: SpeechRate) => void;
  cycleRate: () => SpeechRate;
  speak: (text: string, id?: string) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
}

export function useSpeechSynthesis(initialRate: SpeechRate = 1): UseSpeechSynthesisReturn {
  const isSupported = isSpeechSynthesisSupported();
  const [status, setStatus] = useState<SpeechStatus>("idle");
  const [rate, setRateState] = useState<SpeechRate>(initialRate);
  const [activeId, setActiveId] = useState<string | null>(null);
  const currentTextRef = useRef<string>("");
  const currentIdRef = useRef<string | null>(null);
  const rateRef = useRef<SpeechRate>(initialRate);

  const stop = useCallback(() => {
    if (!isSupported) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore browser speechSynthesis cancellation errors
    }
    setStatus("idle");
    setActiveId(null);
    currentTextRef.current = "";
    currentIdRef.current = null;
  }, [isSupported]);

  const speakWithRate = useCallback(
    (rawText: string, nextRate: SpeechRate, id?: string) => {
      if (!isSupported) return;
      const cleaned = rawText.trim();
      if (!cleaned) return;

      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(cleaned);
        const lang = detectSpeechLang(cleaned);
        utterance.lang = lang;
        utterance.rate = nextRate;

        const voices =
          typeof window.speechSynthesis.getVoices === "function"
            ? window.speechSynthesis.getVoices()
            : [];
        if (voices.length > 0) {
          const langPrefix = lang.toLowerCase();
          const baseLang = langPrefix.split("-")[0];
          const preferred =
            voices.find((v) => v.lang.toLowerCase() === langPrefix) ??
            voices.find((v) => v.lang.toLowerCase().startsWith(baseLang));
          if (preferred) {
            utterance.voice = preferred;
          }
        }

        const resolvedId = id ?? "__default__";
        currentTextRef.current = cleaned;
        currentIdRef.current = resolvedId;

        utterance.onstart = () => {
          setStatus("speaking");
          setActiveId(resolvedId);
        };
        utterance.onpause = () => {
          setStatus("paused");
        };
        utterance.onresume = () => {
          setStatus("speaking");
        };
        utterance.onend = () => {
          setStatus("idle");
          setActiveId(null);
        };
        utterance.onerror = () => {
          setStatus("idle");
          setActiveId(null);
        };

        setStatus("speaking");
        setActiveId(resolvedId);
        window.speechSynthesis.speak(utterance);
      } catch {
        setStatus("idle");
        setActiveId(null);
      }
    },
    [isSupported],
  );

  const speak = useCallback(
    (text: string, id?: string) => {
      speakWithRate(text, rateRef.current, id);
    },
    [speakWithRate],
  );

  const pause = useCallback(() => {
    if (!isSupported) return;
    try {
      window.speechSynthesis.pause();
      setStatus("paused");
    } catch {
      // Ignore
    }
  }, [isSupported]);

  const resume = useCallback(() => {
    if (!isSupported) return;
    try {
      window.speechSynthesis.resume();
      setStatus("speaking");
    } catch {
      // Ignore
    }
  }, [isSupported]);

  const setRate = useCallback(
    (nextRate: SpeechRate) => {
      rateRef.current = nextRate;
      setRateState(nextRate);
      if (status === "speaking" && currentTextRef.current) {
        speakWithRate(currentTextRef.current, nextRate, currentIdRef.current ?? undefined);
      }
    },
    [speakWithRate, status],
  );

  const cycleRate = useCallback((): SpeechRate => {
    const idx = SPEECH_RATE_OPTIONS.indexOf(rateRef.current);
    const next = SPEECH_RATE_OPTIONS[(idx + 1) % SPEECH_RATE_OPTIONS.length];
    setRate(next);
    return next;
  }, [setRate]);

  useEffect(() => {
    return () => {
      if (isSupported) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }, [isSupported]);

  return {
    isSupported,
    status,
    rate,
    activeId,
    setRate,
    cycleRate,
    speak,
    pause,
    resume,
    stop,
  };
}
