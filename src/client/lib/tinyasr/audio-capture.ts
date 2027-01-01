import { TinyAsrError } from "./types";

export const TINYASR_TARGET_SAMPLE_RATE = 16_000;
export const TINYASR_WORKLET_MODULE_URL = "/tinyasr-pcm-processor.js";
const WORKLET_PROCESSOR_NAME = "trieduos-tinyasr-pcm-processor";

/**
 * 将任意采样率的单声道 Float32 PCM 线性重采样为 16 kHz。
 */
export function resampleTo16kHz(
  input: Float32Array,
  inputSampleRate: number,
): Float32Array {
  if (input.length === 0) return new Float32Array(0);
  if (
    !Number.isFinite(inputSampleRate) ||
    inputSampleRate <= 0 ||
    inputSampleRate === TINYASR_TARGET_SAMPLE_RATE
  ) {
    return new Float32Array(input);
  }

  const ratio = inputSampleRate / TINYASR_TARGET_SAMPLE_RATE;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(outLength);

  for (let i = 0; i < outLength; i += 1) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const idx1 = Math.min(idx0 + 1, input.length - 1);
    const frac = srcPos - idx0;
    output[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
  }

  return output;
}

export interface PcmCaptureSession {
  stop: () => Promise<void>;
}

export interface StartPcmCaptureOptions {
  onPcmChunk: (pcm16k: Float32Array) => void;
  onError?: (err: TinyAsrError) => void;
}

interface LegacyAudioProcessingEvent {
  inputBuffer: AudioBuffer;
}

interface LegacyScriptProcessorNode extends AudioNode {
  onaudioprocess: ((event: LegacyAudioProcessingEvent) => void) | null;
}

interface AudioContextWithLegacyProcessor {
  createScriptProcessor?: (
    bufferSize?: number,
    numberOfInputChannels?: number,
    numberOfOutputChannels?: number,
  ) => LegacyScriptProcessorNode;
}

export function mapGetUserMediaError(err: unknown): TinyAsrError {
  const name =
    err && typeof err === "object" && "name" in err
      ? String((err as { name?: unknown }).name ?? "")
      : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return new TinyAsrError("not-allowed", "Microphone permission denied", false);
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return new TinyAsrError("audio-capture", "No microphone device found", false);
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return new TinyAsrError("audio-capture", "Microphone is in use or unreadable", false);
  }
  if (name === "SecurityError") {
    return new TinyAsrError("insecure-context", "Microphone requires HTTPS secure context", false);
  }
  return new TinyAsrError(
    "audio-capture",
    err instanceof Error ? err.message : "Unable to start microphone capture",
    true,
  );
}

/**
 * 启动 16 kHz 单声道 Float32 PCM 麦克风采集，优先使用 AudioWorkletNode，
 * 若浏览器不支持或受限则自动回退到 ScriptProcessorNode。
 */
export async function startPcmMicrophoneCapture(
  options: StartPcmCaptureOptions,
): Promise<PcmCaptureSession> {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    throw new TinyAsrError("audio-capture", "navigator.mediaDevices.getUserMedia is unavailable", true);
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
  } catch (err) {
    throw mapGetUserMediaError(err);
  }

  const AudioCtxCtor =
    typeof window !== "undefined"
      ? window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;

  const stopStreamTracks = () => {
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // 忽略轨道关闭异常
      }
    });
  };

  if (!AudioCtxCtor) {
    stopStreamTracks();
    throw new TinyAsrError("audio-capture", "AudioContext is unavailable", true);
  }

  let audioCtx: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let legacyNode: LegacyScriptProcessorNode | null = null;
  let silentGain: GainNode | null = null;
  let stopped = false;

  const disconnectNodes = () => {
    try {
      if (workletNode) {
        workletNode.port.onmessage = null;
        workletNode.disconnect();
      }
      if (legacyNode) {
        legacyNode.onaudioprocess = null;
        legacyNode.disconnect();
      }
      if (silentGain) {
        silentGain.disconnect();
      }
      if (source) {
        source.disconnect();
      }
    } catch {
      // 忽略断开节点异常
    }
  };

  try {
    try {
      audioCtx = new AudioCtxCtor({ sampleRate: TINYASR_TARGET_SAMPLE_RATE });
    } catch {
      audioCtx = new AudioCtxCtor();
    }

    const activeAudioCtx = audioCtx;
    source = activeAudioCtx.createMediaStreamSource(stream);
    const actualSampleRate = activeAudioCtx.sampleRate || TINYASR_TARGET_SAMPLE_RATE;

    const emitChunk = (raw: Float32Array) => {
      if (stopped || raw.length === 0) return;
      const pcm16k =
        actualSampleRate === TINYASR_TARGET_SAMPLE_RATE
          ? raw
          : resampleTo16kHz(raw, actualSampleRate);
      options.onPcmChunk(pcm16k);
    };

    try {
      if (
        typeof AudioWorkletNode !== "undefined" &&
        activeAudioCtx.audioWorklet &&
        typeof activeAudioCtx.audioWorklet.addModule === "function"
      ) {
        await activeAudioCtx.audioWorklet.addModule(TINYASR_WORKLET_MODULE_URL);
        workletNode = new AudioWorkletNode(activeAudioCtx, WORKLET_PROCESSOR_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
        });
        workletNode.port.onmessage = (ev: MessageEvent<Float32Array>) => {
          if (ev.data instanceof Float32Array) {
            emitChunk(ev.data);
          }
        };
        silentGain = activeAudioCtx.createGain();
        silentGain.gain.value = 0;
        source.connect(workletNode);
        workletNode.connect(silentGain);
        silentGain.connect(activeAudioCtx.destination);
      } else {
        throw new Error("AudioWorklet unavailable");
      }
    } catch {
      // 兼容回退至 ScriptProcessorNode
      if (workletNode) {
        try {
          workletNode.port.onmessage = null;
          workletNode.disconnect();
        } catch {
          // 忽略
        }
        workletNode = null;
      }
      if (silentGain) {
        try {
          silentGain.disconnect();
        } catch {
          // 忽略
        }
        silentGain = null;
      }
      const legacyCtx = activeAudioCtx as unknown as AudioContextWithLegacyProcessor;
      if (typeof legacyCtx.createScriptProcessor !== "function") {
        throw new TinyAsrError(
          "audio-capture",
          "Neither AudioWorklet nor ScriptProcessor is available",
          true,
        );
      }
      legacyNode = legacyCtx.createScriptProcessor(4096, 1, 1);
      legacyNode.onaudioprocess = (event: LegacyAudioProcessingEvent) => {
        const channel = event.inputBuffer.getChannelData(0);
        emitChunk(new Float32Array(channel));
      };
      silentGain = activeAudioCtx.createGain();
      silentGain.gain.value = 0;
      source.connect(legacyNode);
      legacyNode.connect(silentGain);
      silentGain.connect(activeAudioCtx.destination);
    }

    if (activeAudioCtx.state === "suspended") {
      await activeAudioCtx.resume().catch(() => {});
    }
  } catch (err) {
    stopped = true;
    disconnectNodes();
    stopStreamTracks();
    if (audioCtx) {
      await audioCtx.close().catch(() => {});
    }
    if (err instanceof TinyAsrError) {
      throw err;
    }
    throw new TinyAsrError(
      "audio-capture",
      err instanceof Error ? err.message : "Unable to initialize audio capture pipeline",
      true,
    );
  }

  const activeAudioCtx = audioCtx;
  return {
    stop: async () => {
      if (stopped) return;
      stopped = true;
      disconnectNodes();
      stopStreamTracks();
      await activeAudioCtx.close().catch(() => {});
    },
  };
}
