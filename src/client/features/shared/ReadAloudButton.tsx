import { useEffect } from "react";
import { Loader2, Pause, Play, Square, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSpeechSynthesis } from "@/hooks/useSpeechSynthesis";
import { STOP_READ_ALOUD_EVENT } from "@/lib/chat-attachments";
import { stopAllTts } from "@/lib/tts";
import { cn } from "@/lib/utils";
import type { Locale } from "../../../shared/types";

const readAloudStopListeners = new Set<() => void>();

/**
 * 停止当前页面中任意正在朗读的 ReadAloudButton 实例并取消本地 Piper / 浏览器语音队列。
 * 适用于切换对话会话、清空消息、开启新流式回复或启动麦克风语音输入时调用。
 */
export function stopAllReadAloud(): void {
  for (const listener of Array.from(readAloudStopListeners)) {
    try {
      listener();
    } catch {
      // 忽略单个监听清理异常
    }
  }
  try {
    stopAllTts();
  } catch {
    // 忽略本地 Piper / 浏览器语音停止异常
  }
}

export interface ReadAloudButtonProps {
  text: string;
  label?: string;
  locale?: Locale;
  size?: "sm" | "xs";
  disabled?: boolean;
  className?: string;
  testId?: string;
}

/**
 * Compact read-aloud control backed by local Piper TTS (xiaoya) with
 * automatic browser Web Speech API fallback.
 * Automatically hides itself when neither Piper nor `window.speechSynthesis` is supported.
 */
export function ReadAloudButton({
  text,
  label,
  locale = "zh-CN",
  size = "xs",
  disabled = false,
  className,
  testId = "read-aloud-btn",
}: ReadAloudButtonProps) {
  const {
    isSupported,
    status,
    rate,
    engine,
    isLoadingModel,
    modelLoadProgress,
    fallbackReason,
    speak,
    pause,
    resume,
    stop,
    cycleRate,
  } = useSpeechSynthesis(1);

  useEffect(() => {
    readAloudStopListeners.add(stop);
    const handleStopEvent = () => stop();
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener(STOP_READ_ALOUD_EVENT, handleStopEvent);
    }
    return () => {
      readAloudStopListeners.delete(stop);
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener(STOP_READ_ALOUD_EVENT, handleStopEvent);
      }
    };
  }, [stop]);

  useEffect(() => {
    if (disabled && status !== "idle") {
      stop();
    }
  }, [disabled, status, stop]);

  const trimmed = text.trim();
  if (!isSupported || !trimmed) {
    return null;
  }

  const isEn = locale === "en";
  const defaultLabel = label ?? (isEn ? "Read aloud" : "朗读");
  const isActive = status !== "idle";

  const loadingText =
    modelLoadProgress !== null && modelLoadProgress > 0 && modelLoadProgress < 100
      ? isEn
        ? `Loading Xiaoya ${modelLoadProgress}%`
        : `正在下载小雅语音模型 ${modelLoadProgress}%`
      : isEn
        ? "Loading Xiaoya..."
        : "正在加载小雅语音...";

  const activeEngineTag =
    engine === "piper"
      ? isEn
        ? "Xiaoya"
        : "小雅"
      : fallbackReason
        ? isEn
          ? "System fallback"
          : "系统语音"
        : isEn
          ? "System"
          : "系统语音";

  const activeEngineTitle =
    engine === "piper"
      ? isEn
        ? "Local Piper Xiaoya neural voice"
        : "本地小雅语音（Piper 离线模型）"
      : fallbackReason
        ? isEn
          ? `Automatically fell back to system voice (${fallbackReason})`
          : `已自动回退系统语音（${fallbackReason}）`
        : isEn
          ? "Browser system voice"
          : "浏览器系统语音";

  const handlePrimaryClick = () => {
    if (disabled) return;
    if (status === "idle") {
      stopAllReadAloud();
      speak(trimmed);
    } else if (isLoadingModel) {
      stop();
    } else if (status === "speaking") {
      pause();
    } else {
      resume();
    }
  };

  return (
    <div
      className={cn("inline-flex flex-wrap items-center gap-1", className)}
      data-testid={testId}
    >
      <Button
        type="button"
        size="sm"
        variant={isActive ? "secondary" : "ghost"}
        disabled={disabled}
        onClick={handlePrimaryClick}
        aria-label={
          isLoadingModel
            ? loadingText
            : status === "speaking"
              ? isEn
                ? "Pause reading"
                : "暂停朗读"
              : status === "paused"
                ? isEn
                  ? "Resume reading"
                  : "继续朗读"
                : defaultLabel
        }
        className={cn(
          "gap-1 font-sans text-xs",
          size === "xs" ? "h-7 px-2" : "h-8 px-2.5",
        )}
        data-testid={`${testId}-toggle`}
      >
        {isLoadingModel ? (
          <Loader2 className="size-3.5 animate-spin text-ink-you" />
        ) : status === "speaking" ? (
          <Pause className="size-3.5 text-ink-you" />
        ) : status === "paused" ? (
          <Play className="size-3.5 text-ink-you" />
        ) : (
          <Volume2 className="size-3.5 text-ink-you" />
        )}
        <span>
          {isLoadingModel
            ? loadingText
            : status === "speaking"
              ? isEn
                ? "Pause"
                : "暂停"
              : status === "paused"
                ? isEn
                  ? "Resume"
                  : "继续"
                : defaultLabel}
        </span>
      </Button>

      {isActive ? (
        <>
          {!isLoadingModel ? (
            <>
              <span
                title={activeEngineTitle}
                data-testid={`${testId}-engine`}
                className="inline-flex items-center rounded border border-line-soft bg-paper-shade/60 px-1.5 py-0.5 font-sans text-xs leading-none text-ink-muted"
              >
                {activeEngineTag}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={cycleRate}
                className="h-7 px-1.5 font-mono text-xs text-ink-muted"
                aria-label={isEn ? "Switch reading speed" : "切换朗读语速"}
                data-testid={`${testId}-rate`}
              >
                {rate}x
              </Button>
            </>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={stop}
            className="h-7 px-1.5 text-xs text-ink-muted hover:text-red"
            aria-label={isEn ? "Stop reading" : "停止朗读"}
            data-testid={`${testId}-stop`}
          >
            <Square className="size-3" />
          </Button>
        </>
      ) : null}
    </div>
  );
}
