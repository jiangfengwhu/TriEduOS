import { Pause, Play, Square, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSpeechSynthesis } from "@/hooks/useSpeechSynthesis";
import { cn } from "@/lib/utils";
import type { Locale } from "../../../shared/types";

export interface ReadAloudButtonProps {
  text: string;
  label?: string;
  locale?: Locale;
  size?: "sm" | "xs";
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
  className,
  testId = "read-aloud-btn",
}: ReadAloudButtonProps) {
  const { isSupported, status, rate, speak, pause, resume, stop, cycleRate } =
    useSpeechSynthesis(1);

  const trimmed = text.trim();
  if (!isSupported || !trimmed) {
    return null;
  }

  const isEn = locale === "en";
  const defaultLabel = label ?? (isEn ? "Read aloud" : "朗读");
  const isActive = status !== "idle";

  const handlePrimaryClick = () => {
    if (status === "idle") {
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
