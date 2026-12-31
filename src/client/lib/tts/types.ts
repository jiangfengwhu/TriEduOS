export type TtsEnginePreference = "piper" | "browser";

export type TtsActiveEngine = "piper" | "browser";

export type TtsPlaybackStatus = "idle" | "loading" | "speaking" | "paused";

export interface PiperVoiceInferenceConfig {
  noise_scale: number;
  length_scale: number;
  noise_w: number;
}

export interface PiperVoiceConfig {
  audio: {
    sample_rate: number;
    quality?: string;
  };
  phoneme_type: string;
  num_symbols?: number;
  num_speakers: number;
  inference: PiperVoiceInferenceConfig;
  phoneme_id_map: Record<string, number[]>;
}

export interface PiperModelProgress {
  loaded: number;
  total: number;
  percent: number | null;
  asset: "config" | "model";
  fromCache: boolean;
}

export interface PiperModelCacheStatus {
  cached: boolean;
  sizeBytes: number;
  voiceId: string;
}

export interface TtsPlaybackSnapshot {
  engine: TtsActiveEngine;
  status: TtsPlaybackStatus;
  progress: number | null;
  fallbackReason: string | null;
}

export type PiperWorkerRequest =
  | {
      type: "init";
      customBaseUrl?: string;
    }
  | {
      type: "synthesize";
      requestId: number;
      text: string;
      rate: number;
      customBaseUrl?: string;
    }
  | {
      type: "cancel";
      requestId?: number;
    };

export type PiperWorkerResponse =
  | {
      type: "progress";
      requestId?: number;
      progress: PiperModelProgress;
    }
  | {
      type: "ready";
      sampleRate: number;
    }
  | {
      type: "chunk";
      requestId: number;
      audio: Float32Array;
      sampleRate: number;
      sentenceIndex: number;
      totalSentences: number;
    }
  | {
      type: "done";
      requestId: number;
    }
  | {
      type: "error";
      requestId?: number;
      message: string;
    };
