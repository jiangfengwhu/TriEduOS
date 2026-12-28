import { useEffect, useRef, useState } from "react";
import { AlertCircle, Pause, Play, RotateCcw, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Locale } from "../../../shared/types";

export const PLAYBACK_RATES = [1, 1.5, 2] as const;
export type AudioPlaybackRate = (typeof PLAYBACK_RATES)[number];

export function formatAudioDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return "0:00";
  }
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export interface VoiceAudioBubbleProps {
  src: string;
  durationSec?: number | null;
  label?: string;
  locale?: Locale;
  compact?: boolean;
  className?: string;
  testId?: string;
}

/**
 * Inline audio player bubble with play/pause, seekable progress slider,
 * duration readout, and 1x / 1.5x / 2x playback speed toggle.
 * Backed by native <audio> with HTTP Range streaming support.
 */
export function VoiceAudioBubble({
  src,
  durationSec,
  label,
  locale = "zh-CN",
  compact = false,
  className,
  testId = "voice-audio-bubble",
}: VoiceAudioBubbleProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState<number>(
    typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0
      ? durationSec
      : 0,
  );
  const [rateIndex, setRateIndex] = useState(0);
  const [hasError, setHasError] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const isEn = locale === "en";
  const playbackRate = PLAYBACK_RATES[rateIndex];

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setHasError(false);
    if (typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0) {
      setDuration(durationSec);
    }
  }, [src, durationSec]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio || hasError) return;
    if (playing) {
      audio.pause();
      setPlaying(false);
      return;
    }
    try {
      audio.playbackRate = playbackRate;
      await audio.play();
      setPlaying(true);
    } catch {
      setPlaying(false);
      setHasError(true);
    }
  };

  const handleRetryPlay = async () => {
    const audio = audioRef.current;
    if (!audio || retrying) return;
    setRetrying(true);
    setHasError(false);
    try {
      audio.load();
      audio.playbackRate = playbackRate;
      await audio.play();
      setPlaying(true);
    } catch {
      setPlaying(false);
      setHasError(true);
    } finally {
      setRetrying(false);
    }
  };

  const handleSeek = (nextValue: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = nextValue;
    setCurrentTime(nextValue);
  };

  const handleCycleRate = () => {
    setRateIndex((prev) => (prev + 1) % PLAYBACK_RATES.length);
  };

  const effectiveMax = duration > 0 ? duration : Math.max(currentTime, 1);

  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 rounded-sm border border-line-soft bg-paper/90 px-3 py-2",
        compact ? "min-w-48 max-w-xs" : "w-full max-w-md",
        className,
      )}
      data-testid={testId}
    >
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) {
            setDuration(d);
          }
        }}
        onTimeUpdate={(e) => {
          setCurrentTime(e.currentTarget.currentTime);
        }}
        onEnded={() => {
          setPlaying(false);
          setCurrentTime(0);
        }}
        onPause={() => setPlaying(false)}
        onPlay={() => setPlaying(true)}
        onError={() => {
          setPlaying(false);
          setHasError(true);
        }}
      />

      {label ? (
        <div className="flex items-center gap-1.5 text-xs font-medium text-ink-muted">
          <Volume2 className="size-3.5 text-ink-you" />
          <span>{label}</span>
        </div>
      ) : null}

      {hasError ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted"
          data-testid={`${testId}-error`}
        >
          <div className="flex items-center gap-1.5">
            <AlertCircle className="size-3.5 shrink-0 text-red" />
            <span>{isEn ? "Voice message unavailable" : "语音暂不可播放（可能已撤回或失效）"}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={retrying}
            onClick={() => void handleRetryPlay()}
            className="h-6 gap-1 px-2 text-xs"
            data-testid={`${testId}-retry-btn`}
          >
            <RotateCcw className={cn("size-3", retrying && "animate-spin")} />
            <span>{isEn ? "Retry" : "重试播放"}</span>
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={playing ? "default" : "outline"}
            onClick={() => void togglePlay()}
            aria-label={playing ? (isEn ? "Pause voice" : "暂停语音") : isEn ? "Play voice" : "播放语音"}
            className="size-7 shrink-0 rounded-full p-0"
            data-testid={`${testId}-play-btn`}
          >
            {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5 translate-x-px" />}
          </Button>

          <input
            type="range"
            min={0}
            max={effectiveMax}
            step={0.1}
            value={Math.min(currentTime, effectiveMax)}
            onChange={(e) => handleSeek(Number(e.target.value))}
            aria-label={isEn ? "Audio playback progress" : "语音播放进度"}
            className="h-1.5 min-w-0 flex-1 cursor-pointer accent-ink-you"
            data-testid={`${testId}-progress`}
          />

          <span
            className="ll-num shrink-0 font-mono text-xs tabular-nums text-ink-muted"
            data-testid={`${testId}-duration`}
          >
            {playing || currentTime > 0
              ? `${formatAudioDuration(currentTime)}/${formatAudioDuration(duration)}`
              : formatAudioDuration(duration)}
          </span>

          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleCycleRate}
            aria-label={isEn ? "Change playback speed" : "切换播放倍速"}
            className="h-6 shrink-0 px-1.5 font-mono text-xs text-ink-soft"
            data-testid={`${testId}-speed-btn`}
          >
            {playbackRate}x
          </Button>
        </div>
      )}
    </div>
  );
}
