import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Mic, Pause, Play, RotateCcw, Square, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../../../shared/upload-rules";
import type { Locale } from "../../../shared/types";
import { VoiceAudioBubble, formatAudioDuration } from "./VoiceAudioBubble";

export const MAX_VOICE_DURATION_SEC = 180;

export interface RecordedVoicePayload {
  file: File;
  mime: string;
  durationSec: number;
  previewUrl: string;
}

interface RecorderMimeChoice {
  recorderMime: string;
  canonicalMime: string;
  extension: string;
}

export function pickSupportedRecorderMime(): RecorderMimeChoice | null {
  if (typeof MediaRecorder === "undefined") {
    return null;
  }
  const candidates: RecorderMimeChoice[] = [
    { recorderMime: "audio/webm;codecs=opus", canonicalMime: "audio/webm", extension: ".webm" },
    { recorderMime: "audio/webm", canonicalMime: "audio/webm", extension: ".webm" },
    { recorderMime: "audio/mp4", canonicalMime: "audio/mp4", extension: ".m4a" },
    { recorderMime: "audio/ogg;codecs=opus", canonicalMime: "audio/ogg", extension: ".ogg" },
    { recorderMime: "audio/ogg", canonicalMime: "audio/ogg", extension: ".ogg" },
  ];
  if (typeof MediaRecorder.isTypeSupported !== "function") {
    return candidates[0];
  }
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c.recorderMime)) {
      return c;
    }
  }
  return null;
}

export function checkVoiceRecordingSupport(locale: Locale = "zh-CN"): {
  supported: boolean;
  reason?: string;
} {
  const isEn = locale === "en";
  if (typeof window === "undefined") {
    return {
      supported: false,
      reason: isEn
        ? "Voice recording is unavailable in this environment."
        : "当前环境暂不支持录音，请继续使用文字输入。",
    };
  }
  if (window.isSecureContext === false) {
    return {
      supported: false,
      reason: isEn
        ? "Voice recording requires HTTPS. You can continue typing text feedback."
        : "浏览器需要 HTTPS 安全连接才能启用麦克风录音，当前可继续使用文字输入。",
    };
  }
  if (
    typeof MediaRecorder === "undefined" ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    return {
      supported: false,
      reason: isEn
        ? "Your browser does not support audio recording. Text input remains available."
        : "当前浏览器不支持麦克风录音，可继续使用文字输入。",
    };
  }
  return { supported: true };
}

export interface VoiceRecorderBarProps {
  value: RecordedVoicePayload | null;
  onChange: (next: RecordedVoicePayload | null) => void;
  disabled?: boolean;
  maxDurationSec?: number;
  filenamePrefix?: string;
  locale?: Locale;
  compact?: boolean;
  className?: string;
  testIdPrefix?: string;
}

/**
 * Lightweight MediaRecorder voice bar supporting record, pause/resume, stop,
 * inline preview, re-record, and delete. Auto-stops at 180 seconds and degrades
 * gracefully when microphone permission or HTTPS is unavailable.
 */
export function VoiceRecorderBar({
  value,
  onChange,
  disabled = false,
  maxDurationSec = MAX_VOICE_DURATION_SEC,
  filenamePrefix = "voice",
  locale = "zh-CN",
  compact = false,
  className,
  testIdPrefix = "voice-recorder",
}: VoiceRecorderBarProps) {
  const isEn = locale === "en";
  const support = checkVoiceRecordingSupport(locale);

  const [state, setState] = useState<"idle" | "recording" | "paused">("idle");
  const [elapsedSec, setElapsedSec] = useState(0);
  const [permissionError, setPermissionError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const elapsedRef = useRef<number>(0);
  const unmountedRef = useRef<boolean>(false);
  const mimeChoiceRef = useRef<RecorderMimeChoice>({
    recorderMime: "audio/webm",
    canonicalMime: "audio/webm",
    extension: ".webm",
  });

  const stopTracks = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore
        }
      }
      stopTracks();
    };
  }, [stopTracks]);

  const stopRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // Ignore
      }
    }
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setState("idle");
  }, []);

  const startTimer = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      elapsedRef.current += 1;
      setElapsedSec(elapsedRef.current);
      if (elapsedRef.current >= maxDurationSec) {
        toast.info(
          isEn
            ? `Reached maximum voice duration (${maxDurationSec}s). Recording stopped automatically.`
            : `已达到单条语音最长 ${maxDurationSec} 秒限制，已自动停止录制`,
        );
        stopRecording();
      }
    }, 1000);
  }, [isEn, maxDurationSec, stopRecording]);

  const startRecording = async () => {
    if (disabled || !support.supported) return;
    setPermissionError(null);

    if (value?.previewUrl) {
      URL.revokeObjectURL(value.previewUrl);
      onChange(null);
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (unmountedRef.current) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        return;
      }
      streamRef.current = stream;

      const choice = pickSupportedRecorderMime() ?? {
        recorderMime: "",
        canonicalMime: "audio/webm",
        extension: ".webm",
      };
      mimeChoiceRef.current = choice;

      const recorder = choice.recorderMime
        ? new MediaRecorder(stream, { mimeType: choice.recorderMime })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      elapsedRef.current = 0;
      setElapsedSec(0);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        stopTracks();
        if (unmountedRef.current) {
          chunksRef.current = [];
          return;
        }
        const rawBlob = new Blob(chunksRef.current, {
          type: mimeChoiceRef.current.canonicalMime,
        });
        chunksRef.current = [];

        if (rawBlob.size <= 0) {
          setState("idle");
          return;
        }
        if (rawBlob.size > DEFAULT_MAX_UPLOAD_BYTES) {
          toast.error(
            isEn
              ? "Recorded audio exceeds the 10 MB size limit. Please record a shorter clip."
              : "录制的语音超过 10 MB 上限，请缩短录制时长后重试",
          );
          setState("idle");
          return;
        }

        const safeDuration = Math.max(1, Math.min(maxDurationSec, elapsedRef.current || 1));
        const filename = `${filenamePrefix}-${Date.now()}${mimeChoiceRef.current.extension}`;
        const file = new File([rawBlob], filename, {
          type: mimeChoiceRef.current.canonicalMime,
        });
        const previewUrl = URL.createObjectURL(rawBlob);
        onChange({
          file,
          mime: mimeChoiceRef.current.canonicalMime,
          durationSec: safeDuration,
          previewUrl,
        });
        setState("idle");
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setState("recording");
      startTimer();
    } catch (err) {
      stopTracks();
      const errName = err instanceof Error ? err.name : "";
      if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
        setPermissionError(
          isEn
            ? "Microphone permission was denied. Please enable microphone access in your browser settings or continue typing."
            : "未获得麦克风权限，请在浏览器地址栏允许麦克风访问，或继续使用文字输入。",
        );
      } else {
        setPermissionError(
          isEn
            ? "Could not access microphone. Please check your device or continue typing."
            : "无法启动麦克风录音，请检查设备连接或继续使用文字输入。",
        );
      }
      setState("idle");
    }
  };

  const togglePause = () => {
    const recorder = mediaRecorderRef.current;
    if (!recorder) return;
    if (state === "recording" && typeof recorder.pause === "function") {
      recorder.pause();
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setState("paused");
    } else if (state === "paused" && typeof recorder.resume === "function") {
      recorder.resume();
      setState("recording");
      startTimer();
    }
  };

  const handleClear = () => {
    if (value?.previewUrl) {
      URL.revokeObjectURL(value.previewUrl);
    }
    onChange(null);
    setElapsedSec(0);
  };

  if (!support.supported) {
    return (
      <div
        className={cn(
          "flex items-center gap-1.5 rounded-sm border border-line-soft bg-paper-shade/40 px-2.5 py-1.5 text-xs text-ink-muted",
          className,
        )}
        data-testid={`${testIdPrefix}-unsupported`}
      >
        <AlertCircle className="size-3.5 shrink-0 text-ink-muted" />
        <span>{support.reason}</span>
      </div>
    );
  }

  return (
    <div className={cn("space-y-2", className)} data-testid={testIdPrefix}>
      {state !== "idle" ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-red/40 bg-red/5 px-3 py-2"
          data-testid={`${testIdPrefix}-active`}
        >
          <div className="flex items-center gap-2 text-xs font-medium text-red">
            <span
              className={cn(
                "inline-block size-2 rounded-full",
                state === "recording" ? "bg-red" : "bg-amber-500",
              )}
            />
            <span>
              {state === "recording"
                ? isEn
                  ? "Recording..."
                  : "正在录音..."
                : isEn
                  ? "Paused"
                  : "已暂停"}
            </span>
            <span className="ll-num font-mono tabular-nums">
              {formatAudioDuration(elapsedSec)} / {formatAudioDuration(maxDurationSec)}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={togglePause}
              className="h-7 gap-1 px-2 text-xs"
              data-testid={`${testIdPrefix}-pause-btn`}
            >
              {state === "recording" ? (
                <>
                  <Pause className="size-3" />
                  <span>{isEn ? "Pause" : "暂停"}</span>
                </>
              ) : (
                <>
                  <Play className="size-3" />
                  <span>{isEn ? "Resume" : "继续"}</span>
                </>
              )}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={stopRecording}
              className="h-7 gap-1 px-2 text-xs"
              data-testid={`${testIdPrefix}-stop-btn`}
            >
              <Square className="size-3" />
              <span>{isEn ? "Stop" : "完成"}</span>
            </Button>
          </div>
        </div>
      ) : value ? (
        <div className="flex flex-wrap items-center gap-2" data-testid={`${testIdPrefix}-preview`}>
          <VoiceAudioBubble
            src={value.previewUrl}
            durationSec={value.durationSec}
            locale={locale}
            compact={compact}
            className="flex-1"
            testId={`${testIdPrefix}-preview-player`}
          />
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => void startRecording()}
              className="h-7 gap-1 px-2 text-xs"
              data-testid={`${testIdPrefix}-rerecord-btn`}
            >
              <RotateCcw className="size-3" />
              <span>{isEn ? "Re-record" : "重录"}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={handleClear}
              className="h-7 gap-1 px-2 text-xs text-ink-muted hover:text-red"
              data-testid={`${testIdPrefix}-delete-btn`}
            >
              <Trash2 className="size-3" />
              <span>{isEn ? "Delete" : "删除"}</span>
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => void startRecording()}
            className="h-7 gap-1.5 px-2.5 text-xs"
            data-testid={`${testIdPrefix}-start-btn`}
          >
            <Mic className="size-3.5 text-red" />
            <span>{isEn ? "Record voice" : "录制语音"}</span>
          </Button>
          <span className="text-xs text-ink-muted">
            {isEn ? `Up to ${maxDurationSec}s` : `单条最长 ${maxDurationSec} 秒`}
          </span>
        </div>
      )}

      {permissionError ? (
        <div
          className="flex items-center gap-1.5 rounded-sm border border-red/30 bg-red/5 px-2.5 py-1.5 text-xs text-red"
          data-testid={`${testIdPrefix}-error`}
        >
          <AlertCircle className="size-3.5 shrink-0" />
          <span>{permissionError}</span>
        </div>
      ) : null}
    </div>
  );
}
