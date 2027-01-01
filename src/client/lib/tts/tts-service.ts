import { STOP_READ_ALOUD_EVENT } from "@/lib/chat-attachments";
import { reportClientError } from "@/lib/errorReporter";
import { detectMessageSourceLocale } from "@/lib/messaging-utils";
import {
  getTtsEnginePreference,
  readConfiguredPiperBaseUrl,
} from "./config";
import type {
  PiperWorkerRequest,
  PiperWorkerResponse,
  TtsActiveEngine,
  TtsPlaybackSnapshot,
  TtsPlaybackStatus,
} from "./types";

const HAN_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

export function hasChineseCharacters(text: string): boolean {
  return HAN_CHAR_RE.test(text);
}

export function isBrowserSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.speechSynthesis !== "undefined" &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

export function isPiperRuntimeSupported(): boolean {
  if (typeof window === "undefined") return false;
  const hasWorker = typeof Worker !== "undefined";
  const hasWasm = typeof WebAssembly !== "undefined";
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const hasAudioContext =
    typeof win.AudioContext === "function" || typeof win.webkitAudioContext === "function";
  return hasWorker && hasWasm && hasAudioContext;
}

export function isAnyTtsSupported(): boolean {
  return isBrowserSpeechSynthesisSupported() || isPiperRuntimeSupported();
}

export interface PiperWorkerLike {
  postMessage: (message: PiperWorkerRequest) => void;
  terminate: () => void;
  onmessage: ((event: MessageEvent<PiperWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export interface AudioChunkPlayer {
  enqueue: (audio: Float32Array, sampleRate: number) => void;
  markStreamFinished: () => void;
  pause: () => Promise<void> | void;
  resume: () => Promise<void> | void;
  stop: () => void;
}

export interface TtsSpeakCallbacks {
  onStateChange?: (snapshot: TtsPlaybackSnapshot) => void;
  onEnd?: () => void;
}

export interface TtsServiceDependencies {
  createWorker?: () => PiperWorkerLike;
  createAudioPlayer?: (callbacks: {
    onStartPlaying: () => void;
    onDrained: () => void;
    onError: (err: Error) => void;
  }) => AudioChunkPlayer;
  isPiperSupported?: () => boolean;
  isBrowserSpeechSupported?: () => boolean;
  getEnginePreference?: () => "piper" | "browser";
  getCustomBaseUrl?: () => string | undefined;
}

function createWebAudioChunkPlayer(callbacks: {
  onStartPlaying: () => void;
  onDrained: () => void;
  onError: (err: Error) => void;
}): AudioChunkPlayer {
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const AudioCtxCtor = win.AudioContext ?? win.webkitAudioContext;
  if (!AudioCtxCtor) {
    throw new Error("AudioContext is not supported");
  }

  const audioCtx = new AudioCtxCtor();
  const queue: Array<{ audio: Float32Array; sampleRate: number }> = [];
  let activeSource: AudioBufferSourceNode | null = null;
  let playing = false;
  let startedOnce = false;
  let streamFinished = false;
  let stopped = false;

  const playNext = () => {
    if (stopped) return;
    const next = queue.shift();
    if (!next) {
      playing = false;
      activeSource = null;
      if (streamFinished) {
        void audioCtx.close().catch(() => undefined);
        callbacks.onDrained();
      }
      return;
    }

    try {
      const buffer = audioCtx.createBuffer(1, next.audio.length, next.sampleRate);
      buffer.copyToChannel(new Float32Array(next.audio), 0);

      const source = audioCtx.createBufferSource();
      source.buffer = buffer;
      source.connect(audioCtx.destination);
      activeSource = source;
      playing = true;

      if (!startedOnce) {
        startedOnce = true;
        callbacks.onStartPlaying();
      }

      source.onended = () => {
        if (stopped) return;
        if (activeSource === source) {
          activeSource = null;
        }
        playNext();
      };

      if (audioCtx.state === "suspended") {
        void audioCtx.resume().catch(() => undefined);
      }
      source.start(0);
    } catch (err) {
      stopped = true;
      void audioCtx.close().catch(() => undefined);
      const playbackError = err instanceof Error ? err : new Error("Audio playback failed");
      reportClientError({
        error: playbackError,
        errorType: "PiperAudioDecodeError",
        message: playbackError.message,
        metadata: {
          scope: "piper-tts",
          stage: "audio-playback",
          fallback: "browser-speech",
        },
      });
      callbacks.onError(playbackError);
    }
  };

  return {
    enqueue(audio, sampleRate) {
      if (stopped) return;
      queue.push({ audio, sampleRate });
      if (!playing) {
        playNext();
      }
    },
    markStreamFinished() {
      streamFinished = true;
      if (!playing && queue.length === 0 && !stopped) {
        void audioCtx.close().catch(() => undefined);
        callbacks.onDrained();
      }
    },
    async pause() {
      if (stopped) return;
      if (audioCtx.state === "running") {
        await audioCtx.suspend().catch(() => undefined);
      }
    },
    async resume() {
      if (stopped) return;
      if (audioCtx.state === "suspended") {
        await audioCtx.resume().catch(() => undefined);
      }
    },
    stop() {
      stopped = true;
      queue.length = 0;
      if (activeSource) {
        try {
          activeSource.onended = null;
          activeSource.stop();
          activeSource.disconnect();
        } catch {
          // Ignore already stopped source
        }
        activeSource = null;
      }
      void audioCtx.close().catch(() => undefined);
    },
  };
}

function defaultCreatePiperWorker(): PiperWorkerLike {
  return new Worker(new URL("./piper.worker.ts", import.meta.url), {
    type: "module",
  });
}

export class TtsService {
  private readonly deps: Required<TtsServiceDependencies>;
  private worker: PiperWorkerLike | null = null;
  private audioPlayer: AudioChunkPlayer | null = null;
  private activeRequestId = 0;
  private activeEngine: TtsActiveEngine = "piper";
  private activeStatus: TtsPlaybackStatus = "idle";
  private activeCallbacks: TtsSpeakCallbacks | null = null;
  private activeText = "";
  private activeRate = 1;
  private activeFallbackReason: string | null = null;
  private modelReady = false;

  constructor(deps: TtsServiceDependencies = {}) {
    this.deps = {
      createWorker: deps.createWorker ?? defaultCreatePiperWorker,
      createAudioPlayer: deps.createAudioPlayer ?? createWebAudioChunkPlayer,
      isPiperSupported: deps.isPiperSupported ?? isPiperRuntimeSupported,
      isBrowserSpeechSupported:
        deps.isBrowserSpeechSupported ?? isBrowserSpeechSynthesisSupported,
      getEnginePreference: deps.getEnginePreference ?? getTtsEnginePreference,
      getCustomBaseUrl: deps.getCustomBaseUrl ?? readConfiguredPiperBaseUrl,
    };
  }

  private emitState(
    status: TtsPlaybackStatus,
    engine: TtsActiveEngine,
    progress: number | null = null,
    fallbackReason: string | null = this.activeFallbackReason,
  ): void {
    this.activeStatus = status;
    this.activeEngine = engine;
    this.activeFallbackReason = fallbackReason;
    this.activeCallbacks?.onStateChange?.({
      engine,
      status,
      progress,
      fallbackReason,
    });
  }

  private cancelBrowserSpeech(): void {
    if (
      typeof window !== "undefined" &&
      "speechSynthesis" in window &&
      typeof window.speechSynthesis?.cancel === "function"
    ) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser speechSynthesis cancellation errors
      }
    }
  }

  private cleanupActivePlayback(notifyEnd = false): void {
    const prevRequestId = this.activeRequestId;
    this.activeRequestId += 1;

    if (this.worker && prevRequestId > 0) {
      try {
        this.worker.postMessage({ type: "cancel", requestId: prevRequestId });
      } catch {
        // Ignore worker postMessage errors
      }
    }

    if (this.audioPlayer) {
      try {
        this.audioPlayer.stop();
      } catch {
        // Ignore audio player cleanup errors
      }
      this.audioPlayer = null;
    }

    this.cancelBrowserSpeech();

    const prevCallbacks = this.activeCallbacks;
    this.activeCallbacks = null;
    this.activeStatus = "idle";
    this.activeFallbackReason = null;

    if (notifyEnd && prevCallbacks) {
      prevCallbacks.onStateChange?.({
        engine: this.activeEngine,
        status: "idle",
        progress: null,
        fallbackReason: null,
      });
      prevCallbacks.onEnd?.();
    }
  }

  private ensureWorker(): PiperWorkerLike {
    if (this.worker) return this.worker;
    const worker = this.deps.createWorker();
    worker.onmessage = (event: MessageEvent<PiperWorkerResponse>) => {
      this.handleWorkerMessage(event.data);
    };
    worker.onerror = (event: ErrorEvent | Event) => {
      const msg =
        "message" in event && typeof event.message === "string" && event.message
          ? event.message
          : "Piper Worker error";
      reportClientError({
        error: "error" in event ? (event as ErrorEvent).error : undefined,
        errorType: "PiperWorkerError",
        message: msg,
        metadata: {
          scope: "piper-tts",
          stage: "worker-runtime",
          fallback: "browser-speech",
        },
      });
      this.handlePiperFailure(this.activeRequestId, msg);
    };
    this.worker = worker;
    return worker;
  }

  private handleWorkerMessage(msg: PiperWorkerResponse): void {
    if (!msg) return;

    if (msg.type === "ready") {
      this.modelReady = true;
      return;
    }

    if (typeof msg.requestId === "number" && msg.requestId !== this.activeRequestId) {
      return;
    }

    if (msg.type === "progress") {
      if (this.activeStatus === "loading") {
        const pct = msg.progress.asset === "model" ? msg.progress.percent : 0;
        this.emitState("loading", "piper", pct, null);
      }
      return;
    }

    if (msg.type === "chunk") {
      if (this.audioPlayer) {
        this.audioPlayer.enqueue(msg.audio, msg.sampleRate);
      }
      return;
    }

    if (msg.type === "done") {
      if (this.audioPlayer) {
        this.audioPlayer.markStreamFinished();
      }
      return;
    }

    if (msg.type === "error") {
      this.handlePiperFailure(msg.requestId ?? this.activeRequestId, msg.message);
    }
  }

  private handlePiperFailure(requestId: number, reason: string): void {
    if (requestId !== this.activeRequestId) return;

    const canFallbackToBrowser = this.deps.isBrowserSpeechSupported() && Boolean(this.activeText);
    reportClientError({
      errorType: "PiperFallbackError",
      message: reason || "Piper TTS synthesis failed",
      metadata: {
        scope: "piper-tts",
        stage: "piper-fallback",
        fallback: canFallbackToBrowser ? "browser-speech" : "none",
      },
    });

    if (this.audioPlayer) {
      this.audioPlayer.stop();
      this.audioPlayer = null;
    }

    // Reset broken worker so future retries start clean
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Ignore terminate errors
      }
      this.worker = null;
      this.modelReady = false;
    }

    // Automatically fall back to browser speechSynthesis without interrupting user
    if (canFallbackToBrowser) {
      this.speakWithBrowserSpeech(requestId, this.activeText, this.activeRate, reason);
      return;
    }

    const callbacks = this.activeCallbacks;
    this.activeCallbacks = null;
    this.activeStatus = "idle";
    callbacks?.onStateChange?.({
      engine: "piper",
      status: "idle",
      progress: null,
      fallbackReason: reason,
    });
    callbacks?.onEnd?.();
  }

  private speakWithBrowserSpeech(
    requestId: number,
    text: string,
    rate: number,
    fallbackReason: string | null,
  ): void {
    if (!this.deps.isBrowserSpeechSupported()) {
      this.emitState("idle", "browser", null, fallbackReason);
      this.activeCallbacks?.onEnd?.();
      this.activeCallbacks = null;
      return;
    }

    try {
      this.cancelBrowserSpeech();
      const utterance = new SpeechSynthesisUtterance(text);
      const locale = detectMessageSourceLocale(text);
      const lang = locale === "zh-CN" ? "zh-CN" : "en-US";
      utterance.lang = lang;
      utterance.rate = rate;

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

      utterance.onstart = () => {
        if (this.activeRequestId !== requestId) return;
        this.emitState("speaking", "browser", null, fallbackReason);
      };
      utterance.onpause = () => {
        if (this.activeRequestId !== requestId) return;
        this.emitState("paused", "browser", null, fallbackReason);
      };
      utterance.onresume = () => {
        if (this.activeRequestId !== requestId) return;
        this.emitState("speaking", "browser", null, fallbackReason);
      };
      utterance.onend = () => {
        if (this.activeRequestId !== requestId) return;
        const callbacks = this.activeCallbacks;
        this.activeCallbacks = null;
        this.activeStatus = "idle";
        callbacks?.onStateChange?.({
          engine: "browser",
          status: "idle",
          progress: null,
          fallbackReason: null,
        });
        callbacks?.onEnd?.();
      };
      utterance.onerror = (event: SpeechSynthesisErrorEvent | Event) => {
        if (this.activeRequestId !== requestId) return;
        const errCode =
          event && "error" in event && typeof event.error === "string" ? event.error : undefined;
        if (errCode !== "canceled" && errCode !== "interrupted") {
          reportClientError({
            errorType: "BrowserSpeechSynthesisError",
            message: errCode
              ? `Browser SpeechSynthesis error: ${errCode}`
              : "Browser SpeechSynthesis playback error",
            metadata: {
              scope: "piper-tts",
              stage: "browser-speech",
              fallback: "none",
              ...(errCode ? { errorCode: errCode } : {}),
            },
          });
        }
        const callbacks = this.activeCallbacks;
        this.activeCallbacks = null;
        this.activeStatus = "idle";
        callbacks?.onStateChange?.({
          engine: "browser",
          status: "idle",
          progress: null,
          fallbackReason: null,
        });
        callbacks?.onEnd?.();
      };

      this.emitState("speaking", "browser", null, fallbackReason);
      window.speechSynthesis.speak(utterance);
    } catch (err) {
      reportClientError({
        error: err,
        errorType: "BrowserSpeechSynthesisError",
        message: err instanceof Error ? err.message : "Browser SpeechSynthesis init failed",
        metadata: {
          scope: "piper-tts",
          stage: "browser-speech-init",
          fallback: "none",
        },
      });
      const callbacks = this.activeCallbacks;
      this.activeCallbacks = null;
      this.activeStatus = "idle";
      callbacks?.onStateChange?.({
        engine: "browser",
        status: "idle",
        progress: null,
        fallbackReason,
      });
      callbacks?.onEnd?.();
    }
  }

  public speak(text: string, rate: number, callbacks: TtsSpeakCallbacks = {}): void {
    const cleaned = text.trim();
    if (!cleaned) return;

    // Stop any previous speaker
    this.cleanupActivePlayback(false);

    const requestId = this.activeRequestId;
    this.activeCallbacks = callbacks;
    this.activeText = cleaned;
    this.activeRate = rate;

    const preference = this.deps.getEnginePreference();
    const shouldTryPiper =
      preference === "piper" &&
      hasChineseCharacters(cleaned) &&
      this.deps.isPiperSupported();

    if (!shouldTryPiper) {
      const fallbackReason =
        preference === "piper" && hasChineseCharacters(cleaned) && !this.deps.isPiperSupported()
          ? "浏览器不支持本地语音推理环境"
          : null;
      this.speakWithBrowserSpeech(requestId, cleaned, rate, fallbackReason);
      return;
    }

    try {
      const worker = this.ensureWorker();
      this.audioPlayer = this.deps.createAudioPlayer({
        onStartPlaying: () => {
          if (this.activeRequestId !== requestId) return;
          this.emitState("speaking", "piper", null, null);
        },
        onDrained: () => {
          if (this.activeRequestId !== requestId) return;
          this.audioPlayer = null;
          const cb = this.activeCallbacks;
          this.activeCallbacks = null;
          this.activeStatus = "idle";
          cb?.onStateChange?.({
            engine: "piper",
            status: "idle",
            progress: null,
            fallbackReason: null,
          });
          cb?.onEnd?.();
        },
        onError: (err) => {
          this.handlePiperFailure(requestId, err.message);
        },
      });

      this.emitState("loading", "piper", this.modelReady ? null : 0, null);
      worker.postMessage({
        type: "synthesize",
        requestId,
        text: cleaned,
        rate,
        customBaseUrl: this.deps.getCustomBaseUrl(),
      });
    } catch (err) {
      this.handlePiperFailure(
        requestId,
        err instanceof Error ? err.message : "Unable to start Piper TTS",
      );
    }
  }

  public pause(): void {
    if (this.activeStatus !== "speaking") return;
    if (this.activeEngine === "piper" && this.audioPlayer) {
      void this.audioPlayer.pause();
      this.emitState("paused", "piper", null, this.activeFallbackReason);
      return;
    }
    if (this.activeEngine === "browser" && this.deps.isBrowserSpeechSupported()) {
      try {
        window.speechSynthesis.pause();
        this.emitState("paused", "browser", null, this.activeFallbackReason);
      } catch {
        // Ignore pause errors
      }
    }
  }

  public resume(): void {
    if (this.activeStatus !== "paused") return;
    if (this.activeEngine === "piper" && this.audioPlayer) {
      void this.audioPlayer.resume();
      this.emitState("speaking", "piper", null, this.activeFallbackReason);
      return;
    }
    if (this.activeEngine === "browser" && this.deps.isBrowserSpeechSupported()) {
      try {
        window.speechSynthesis.resume();
        this.emitState("speaking", "browser", null, this.activeFallbackReason);
      } catch {
        // Ignore resume errors
      }
    }
  }

  public stop(): void {
    this.cleanupActivePlayback(true);
  }

  public dispose(): void {
    this.cleanupActivePlayback(false);
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Ignore terminate errors
      }
      this.worker = null;
      this.modelReady = false;
    }
  }
}

export const ttsService = new TtsService();

export function stopAllTts(): void {
  ttsService.stop();
}

// Listen for global stop-read-aloud broadcasts so Piper playback always stops immediately
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener(STOP_READ_ALOUD_EVENT, () => {
    ttsService.stop();
  });
}
