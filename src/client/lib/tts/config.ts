import type { PiperVoiceInferenceConfig, TtsEnginePreference } from "./types";

/**
 * 官方 Piper 中文女声模型：xiaoya（小雅）
 * 模型来源：rhasspy/piper-voices (`zh_CN-xiao_ya-medium`)
 * 数据集与许可说明：基于 openspeech/BZNSYP 数据集训练，仅供非商业用途（Non-commercial use only）。
 */
export const PIPER_XIAOYA_VOICE_ID = "zh_CN-xiao_ya-medium";
export const PIPER_XIAOYA_MODEL_PATH =
  "zh/zh_CN/xiao_ya/medium/zh_CN-xiao_ya-medium.onnx";
export const PIPER_XIAOYA_CONFIG_PATH =
  "zh/zh_CN/xiao_ya/medium/zh_CN-xiao_ya-medium.onnx.json";

export const PIPER_XIAOYA_SAMPLE_RATE = 22050;
export const PIPER_XIAOYA_NUM_SPEAKERS = 1;
export const PIPER_XIAOYA_APPROX_SIZE_MB = 60.3;

export const PIPER_XIAOYA_DEFAULT_INFERENCE: Readonly<PiperVoiceInferenceConfig> = {
  noise_scale: 0.667,
  length_scale: 1.0,
  noise_w: 0.8,
};

export const PIPER_XIAOYA_LICENSE_NOTICE_ZH =
  "语音模型来源：rhasspy/piper-voices（zh_CN-xiao_ya-medium），基于 openspeech/BZNSYP 数据集训练，仅供非商业用途。";
export const PIPER_XIAOYA_LICENSE_NOTICE_EN =
  "Voice model source: rhasspy/piper-voices (zh_CN-xiao_ya-medium), trained on openspeech/BZNSYP (non-commercial use only).";

export const PIPER_PRIMARY_MODEL_BASE_URL =
  "https://huggingface.co/rhasspy/piper-voices/resolve/main";
export const PIPER_FALLBACK_MIRROR_BASE_URL =
  "https://hf-mirror.com/rhasspy/piper-voices/resolve/main";

export const PIPER_CACHE_NAME = "trieduos-piper-tts-v1";
export const TTS_PREFERENCE_STORAGE_KEY = "trieduos.tts.engine";

export function readConfiguredPiperBaseUrl(): string | undefined {
  try {
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    const raw = env?.VITE_PIPER_MODEL_BASE_URL?.trim();
    return raw ? raw.replace(/\/+$/, "") : undefined;
  } catch {
    return undefined;
  }
}

export function buildPiperAssetUrls(relativePath: string, customBaseUrl?: string): string[] {
  const cleanRel = relativePath.replace(/^\/+/, "");
  const bases: string[] = [];

  const configured = (customBaseUrl ?? readConfiguredPiperBaseUrl())?.trim().replace(/\/+$/, "");
  if (configured) {
    bases.push(configured);
  }
  bases.push(PIPER_PRIMARY_MODEL_BASE_URL, PIPER_FALLBACK_MIRROR_BASE_URL);

  const uniqueUrls: string[] = [];
  for (const base of bases) {
    const url = `${base}/${cleanRel}`;
    if (!uniqueUrls.includes(url)) {
      uniqueUrls.push(url);
    }
  }
  return uniqueUrls;
}

const preferenceListeners = new Set<(pref: TtsEnginePreference) => void>();

export function getTtsEnginePreference(): TtsEnginePreference {
  if (typeof window === "undefined") return "piper";
  try {
    const saved = window.localStorage?.getItem(TTS_PREFERENCE_STORAGE_KEY);
    if (saved === "browser" || saved === "piper") {
      return saved;
    }
  } catch {
    // Ignore storage access errors (e.g., private browsing)
  }
  return "piper";
}

export function setTtsEnginePreference(pref: TtsEnginePreference): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage?.setItem(TTS_PREFERENCE_STORAGE_KEY, pref);
    } catch {
      // Ignore storage access errors
    }
  }
  for (const listener of Array.from(preferenceListeners)) {
    try {
      listener(pref);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeTtsEnginePreference(
  listener: (pref: TtsEnginePreference) => void,
): () => void {
  preferenceListeners.add(listener);
  return () => {
    preferenceListeners.delete(listener);
  };
}
