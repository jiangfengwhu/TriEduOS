import { useEffect } from "react";
import { Pause, Play, Square, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSpeechSynthesis } from "@/hooks/useSpeechSynthesis";
import { STOP_READ_ALOUD_EVENT } from "@/lib/chat-attachments";
import { cn } from "@/lib/utils";
import type { Locale } from "../../../shared/types";

const readAloudStopListeners = new Set<() => void>();

/**
 * 停止当前页面中任意正在朗读的 ReadAloudButton 实例并取消浏览器语音队列。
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
  if (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.speechSynthesis?.cancel === "function"
  ) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // 忽略浏览器 speechSynthesis 取消异常
    }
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
 * Compact browser-native Web Speech API read-aloud control.
 * Automatically hides itself when `window.speechSynthesis` is unsupported.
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
  const { isSupported, status, rate, speak, pause, resume, stop, cycleRate } =
    useSpeechSynthesis(1);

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

  const handlePrimaryClick = () => {
    if (disabled) return;
    if (status === "idle") {
      stopAllReadAloud();
      speak(trimmed);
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
          status === "speaking"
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
        {status === "speaking" ? (
          <Pause className="size-3.5 text-ink-you" />
        ) : status === "paused" ? (
          <Play className="size-3.5 text-ink-you" />
        ) : (
          <Volume2 className="size-3.5 text-ink-you" />
        )}
        <span>
          {status === "speaking"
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
