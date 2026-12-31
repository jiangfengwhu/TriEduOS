/**
 * 轻量语音转文字（STT）引擎偏好持久化与浏览器能力探针。
 * 保持零重依赖，可安全在首屏 Hook 中直接引用，不增加首屏包体。
 */

export type SttEnginePreference = "auto" | "tinyasr" | "browser";
export type SttActiveEngine = "tinyasr" | "browser";

export const STT_ENGINE_PREFERENCE_STORAGE_KEY = "trieduos:stt-engine-preference:v1";

export const STT_ENGINE_PREFERENCE_CHANGE_EVENT = "trieduos:stt-engine-preference-change";

export function isValidSttEnginePreference(value: unknown): value is SttEnginePreference {
  return value === "auto" || value === "tinyasr" || value === "browser";
}

export function readSttEnginePreference(): SttEnginePreference {
  if (typeof window === "undefined") return "auto";
  try {
    const raw = window.localStorage?.getItem(STT_ENGINE_PREFERENCE_STORAGE_KEY);
    if (isValidSttEnginePreference(raw)) {
      return raw;
    }
  } catch {
    // 忽略隐私模式或存储受限异常
  }
  return "auto";
}

export function writeSttEnginePreference(preference: SttEnginePreference): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(STT_ENGINE_PREFERENCE_STORAGE_KEY, preference);
  } catch {
    // 忽略隐私模式或存储受限异常
  }
  try {
    if (typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
      window.dispatchEvent(
        new CustomEvent<SttEnginePreference>(STT_ENGINE_PREFERENCE_CHANGE_EVENT, {
          detail: preference,
        }),
      );
    }
  } catch {
    // 忽略自定义事件派发异常
  }
}

export interface TinyAsrSupportInfo {
  isSupported: boolean;
  reason: "no_window" | "insecure_context" | "no_wasm" | "no_worker" | "no_media_devices" | null;
}

/**
 * 检查当前浏览器是否具备运行 TinyASR 本地 WASM + Web Worker + 麦克风采集的基础能力。
 */
export function getTinyAsrSupportInfo(): TinyAsrSupportInfo {
  if (typeof window === "undefined") {
    return { isSupported: false, reason: "no_window" };
  }
  if (window.isSecureContext === false) {
    return { isSupported: false, reason: "insecure_context" };
  }
  if (typeof WebAssembly === "undefined" || typeof WebAssembly.instantiate !== "function") {
    return { isSupported: false, reason: "no_wasm" };
  }
  if (typeof Worker === "undefined") {
    return { isSupported: false, reason: "no_worker" };
  }
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  if (!nav?.mediaDevices || typeof nav.mediaDevices.getUserMedia !== "function") {
    return { isSupported: false, reason: "no_media_devices" };
  }
  return { isSupported: true, reason: null };
}

export function isTinyAsrSupported(): boolean {
  return getTinyAsrSupportInfo().isSupported;
}
