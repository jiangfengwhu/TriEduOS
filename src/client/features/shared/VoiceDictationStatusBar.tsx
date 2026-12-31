import { AlertCircle, Cpu, Globe, Loader2, Sparkles, X } from "lucide-react";
import type { Locale } from "@shared/types";
import { Button } from "@/components/ui/button";
import type {
  SttActiveEngine,
  SttEnginePreference,
  SttSessionStatus,
  TinyAsrLoadProgress,
} from "@/hooks/useSpeechRecognition";

export interface VoiceDictationStatusBarProps {
  locale?: Locale;
  status: SttSessionStatus;
  isListening: boolean;
  isLoadingModel: boolean;
  loadProgress: TinyAsrLoadProgress | null;
  activeEngine: SttActiveEngine | null;
  enginePreference: SttEnginePreference;
  isTinyAsrAvailable: boolean;
  isBrowserSpeechAvailable: boolean;
  interimTranscript: string;
  fallbackNotice: string | null;
  error: string | null;
  onStop: () => void;
  onCancel: () => void;
  onClearError: () => void;
  onEnginePreferenceChange: (next: SttEnginePreference) => void;
  listeningTestId?: string;
  errorTestId?: string;
  loadingTestId?: string;
  className?: string;
}

function getProgressLabel(progress: TinyAsrLoadProgress | null, locale: Locale): string {
  const isEn = locale === "en";
  if (!progress) {
    return isEn ? "Preparing local speech model..." : "正在准备本地语音模型...";
  }
  const pct = Math.max(0, Math.min(100, Math.round(progress.percent)));
  switch (progress.stage) {
    case "checking_cache":
      return isEn ? "Checking local voice model cache..." : "正在检查本地语音模型缓存...";
    case "downloading":
      return progress.fromCache
        ? isEn
          ? `Loading cached voice model (${pct}%)...`
          : `正在读取已缓存语音模型（${pct}%）...`
        : isEn
          ? `Downloading local TinyASR model (${pct}%)...`
          : `首次下载本地 TinyASR 语音模型（${pct}%）...`;
    case "decompressing":
      return isEn
        ? `Decompressing voice model (${pct}%)...`
        : `正在解压语音模型（${pct}%）...`;
    case "initializing":
      return isEn
        ? `Initializing local WASM engine (${pct}%)...`
        : `正在初始化本地 WASM 识别引擎（${pct}%）...`;
    case "ready":
      return isEn ? "Local TinyASR ready" : "本地 TinyASR 引擎已就绪";
  }
}

function getEngineBadgeLabel(engine: SttActiveEngine | null, locale: Locale): string {
  const isEn = locale === "en";
  if (engine === "tinyasr") {
    return isEn ? "Local TinyASR" : "本地 TinyASR";
  }
  return isEn ? "Browser Voice" : "浏览器语音";
}

export function VoiceDictationStatusBar({
  locale = "zh-CN",
  status,
  isListening,
  isLoadingModel,
  loadProgress,
  activeEngine,
  enginePreference,
  isTinyAsrAvailable,
  isBrowserSpeechAvailable,
  interimTranscript,
  fallbackNotice,
  error,
  onStop,
  onCancel,
  onClearError,
  onEnginePreferenceChange,
  listeningTestId = "assistant-voice-listening-bar",
  errorTestId = "assistant-voice-error-bar",
  loadingTestId = "assistant-voice-loading-bar",
  className = "mx-1 mt-1",
}: VoiceDictationStatusBarProps) {
  const isEn = locale === "en";
  const showEngineSwitcher = isTinyAsrAvailable && isBrowserSpeechAvailable;

  return (
    <>
      {isLoadingModel ? (
        <div
          data-testid={loadingTestId}
          className={`${className} space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/70 px-2.5 py-2 text-xs text-ink`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <Loader2 className="size-3.5 shrink-0 animate-spin text-ink-you motion-reduce:animate-none" />
              <span className="truncate font-medium">
                {status === "requesting_mic"
                  ? isEn
                    ? "Requesting microphone permission..."
                    : "正在申请麦克风权限，请在浏览器提示中点击允许..."
                  : getProgressLabel(loadProgress, locale)}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {status === "loading_model" && loadProgress ? (
                <span className="tabular-nums text-ink-muted">
                  {Math.max(0, Math.min(100, Math.round(loadProgress.percent)))}%
                </span>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="min-h-9 px-2 text-xs text-ink-muted hover:text-ink sm:min-h-0 sm:h-6"
                onClick={onCancel}
              >
                {isEn ? "Cancel" : "取消"}
              </Button>
            </div>
          </div>
          {status === "loading_model" && loadProgress ? (
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.max(0, Math.min(100, Math.round(loadProgress.percent)))}
              className="h-1.5 w-full overflow-hidden rounded-full bg-paper-edge/60"
            >
              <div
                className="h-full rounded-full bg-ink-you transition-[width] duration-200"
                style={{
                  width: `${Math.max(4, Math.min(100, Math.round(loadProgress.percent)))}%`,
                }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {isListening || status === "finishing" ? (
        <div
          data-testid={listeningTestId}
          className={`${className} flex flex-wrap items-center justify-between gap-2 rounded-sm border border-ink-you/40 bg-paper-shade/70 px-2.5 py-1.5 text-xs text-ink`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span
              aria-hidden="true"
              /* motion-allow: pulse */
              className="size-2 shrink-0 animate-pulse rounded-full bg-red motion-reduce:animate-none"
            />
            <span
              data-testid="voice-active-engine-badge"
              className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-line-soft bg-paper px-1.5 py-0.5 text-xs text-ink-muted"
            >
              {activeEngine === "tinyasr" ? (
                <Cpu className="size-3 text-ink-you" aria-hidden="true" />
              ) : (
                <Globe className="size-3 text-ink-you" aria-hidden="true" />
              )}
              <span>{getEngineBadgeLabel(activeEngine, locale)}</span>
            </span>
            <span className="truncate">
              {status === "finishing"
                ? isEn
                  ? "Finalizing transcript..."
                  : "正在完成语音转写..."
                : interimTranscript
                  ? isEn
                    ? `Listening: ${interimTranscript}`
                    : `正在识别：${interimTranscript}`
                  : isEn
                    ? "Listening... speak your question"
                    : "正在聆听，请说出你的问题..."}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {showEngineSwitcher ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="min-h-9 px-2 text-xs text-ink-muted hover:text-ink sm:min-h-0 sm:h-6"
                data-testid="voice-engine-quick-switch-btn"
                onClick={() => {
                  onCancel();
                  onEnginePreferenceChange(
                    activeEngine === "tinyasr" ? "browser" : "tinyasr",
                  );
                }}
              >
                {activeEngine === "tinyasr"
                  ? isEn
                    ? "Use Browser"
                    : "切浏览器语音"
                  : isEn
                    ? "Use TinyASR"
                    : "切本地 TinyASR"}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="min-h-9 px-2 text-xs text-ink-you sm:min-h-0 sm:h-6"
              onClick={onStop}
            >
              {isEn ? "Stop" : "结束口述"}
            </Button>
          </div>
        </div>
      ) : null}

      {fallbackNotice && !error ? (
        <div
          data-testid="voice-fallback-notice-bar"
          className={`${className} flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/55 px-2.5 py-1.5 text-xs text-ink-muted`}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <Sparkles className="size-3.5 shrink-0 text-ink-you" aria-hidden="true" />
            <span>{fallbackNotice}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={isEn ? "Dismiss notice" : "关闭提示"}
            className="min-h-9 px-1.5 text-xs sm:min-h-0 sm:h-6"
            onClick={onClearError}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      ) : null}

      {error ? (
        <div
          data-testid={errorTestId}
          className={`${className} flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/60 px-2.5 py-1.5 text-xs text-ink-muted`}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertCircle className="size-3.5 shrink-0 text-red" aria-hidden="true" />
            <span>{error}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {showEngineSwitcher ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="min-h-9 px-2 text-xs text-ink-you sm:min-h-0 sm:h-6"
                onClick={() => {
                  const nextEngine: SttEnginePreference =
                    enginePreference === "browser" ? "tinyasr" : "browser";
                  onEnginePreferenceChange(nextEngine);
                }}
              >
                {enginePreference === "browser"
                  ? isEn
                    ? "Switch to TinyASR"
                    : "切回本地 TinyASR"
                  : isEn
                    ? "Switch to Browser"
                    : "改用浏览器识别"}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="min-h-9 px-2 text-xs sm:min-h-0 sm:h-6 sm:px-1.5"
              onClick={onClearError}
            >
              {isEn ? "Got it" : "知道了"}
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
