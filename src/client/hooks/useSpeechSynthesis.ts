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

let activeSpeechOwnerToken: symbol | null = null;

export function useSpeechSynthesis(initialRate: SpeechRate = 1): UseSpeechSynthesisReturn {
  const isSupported = isSpeechSynthesisSupported();
  const [status, setStatus] = useState<SpeechStatus>("idle");
  const [rate, setRateState] = useState<SpeechRate>(initialRate);
  const [activeId, setActiveId] = useState<string | null>(null);
  const currentTextRef = useRef<string>("");
  const currentIdRef = useRef<string | null>(null);
  const rateRef = useRef<SpeechRate>(initialRate);
  const statusRef = useRef<SpeechStatus>("idle");
  const pendingRateRestartRef = useRef<boolean>(false);
  const utteranceSeqRef = useRef<number>(0);
  const ownerTokenRef = useRef<symbol | null>(null);
  if (ownerTokenRef.current === null) {
    ownerTokenRef.current = Symbol("speech-synthesis-owner");
  }

  const updateStatus = useCallback((next: SpeechStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const stop = useCallback(() => {
    if (!isSupported) return;
    pendingRateRestartRef.current = false;
    utteranceSeqRef.current += 1;
    if (activeSpeechOwnerToken === ownerTokenRef.current || statusRef.current !== "idle") {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser speechSynthesis cancellation errors
      }
      if (activeSpeechOwnerToken === ownerTokenRef.current) {
        activeSpeechOwnerToken = null;
      }
    }
    updateStatus("idle");
    setActiveId(null);
    currentTextRef.current = "";
    currentIdRef.current = null;
  }, [isSupported, updateStatus]);

  const speakWithRate = useCallback(
    (rawText: string, nextRate: SpeechRate, id?: string) => {
      if (!isSupported) return;
      const cleaned = rawText.trim();
      if (!cleaned) return;

      const seq = utteranceSeqRef.current + 1;
      utteranceSeqRef.current = seq;
      pendingRateRestartRef.current = false;

      try {
        activeSpeechOwnerToken = ownerTokenRef.current;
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
          if (utteranceSeqRef.current !== seq) return;
          updateStatus("speaking");
          setActiveId(resolvedId);
        };
        utterance.onpause = () => {
          if (utteranceSeqRef.current !== seq) return;
          updateStatus("paused");
        };
        utterance.onresume = () => {
          if (utteranceSeqRef.current !== seq) return;
          updateStatus("speaking");
        };
        utterance.onend = () => {
          if (utteranceSeqRef.current !== seq) return;
          if (activeSpeechOwnerToken === ownerTokenRef.current) {
            activeSpeechOwnerToken = null;
          }
          updateStatus("idle");
          setActiveId(null);
        };
        utterance.onerror = () => {
          if (utteranceSeqRef.current !== seq) return;
          if (activeSpeechOwnerToken === ownerTokenRef.current) {
            activeSpeechOwnerToken = null;
          }
          updateStatus("idle");
          setActiveId(null);
        };

        updateStatus("speaking");
        setActiveId(resolvedId);
        window.speechSynthesis.speak(utterance);
      } catch {
        if (activeSpeechOwnerToken === ownerTokenRef.current) {
          activeSpeechOwnerToken = null;
        }
        updateStatus("idle");
        setActiveId(null);
      }
    },
    [isSupported, updateStatus],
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
      updateStatus("paused");
    } catch {
      // Ignore
    }
  }, [isSupported, updateStatus]);

  const resume = useCallback(() => {
    if (!isSupported) return;
    if (pendingRateRestartRef.current && currentTextRef.current) {
      pendingRateRestartRef.current = false;
      speakWithRate(currentTextRef.current, rateRef.current, currentIdRef.current ?? undefined);
      return;
    }
    try {
      window.speechSynthesis.resume();
      updateStatus("speaking");
    } catch {
      // Ignore
    }
  }, [isSupported, speakWithRate, updateStatus]);

  const setRate = useCallback(
    (nextRate: SpeechRate) => {
      rateRef.current = nextRate;
      setRateState(nextRate);
      if (!currentTextRef.current) return;
      if (statusRef.current === "speaking") {
        speakWithRate(currentTextRef.current, nextRate, currentIdRef.current ?? undefined);
      } else if (statusRef.current === "paused") {
        pendingRateRestartRef.current = true;
      }
    },
    [speakWithRate],
  );

  const cycleRate = useCallback((): SpeechRate => {
    const idx = SPEECH_RATE_OPTIONS.indexOf(rateRef.current);
    const next = SPEECH_RATE_OPTIONS[(idx + 1) % SPEECH_RATE_OPTIONS.length];
    setRate(next);
    return next;
  }, [setRate]);

  useEffect(() => {
    const token = ownerTokenRef.current;
    return () => {
      if (isSupported && activeSpeechOwnerToken === token) {
        activeSpeechOwnerToken = null;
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
