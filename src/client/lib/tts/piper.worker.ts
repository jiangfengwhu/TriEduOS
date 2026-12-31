/// <reference lib="webworker" />

import {
  PHONEME_TO_ID,
  phonemesToIds,
  phonemizeChineseSentence,
  splitIntoSentences,
} from "./chinese-phonemizer";
import {
  PIPER_XIAOYA_CONFIG_PATH,
  PIPER_XIAOYA_DEFAULT_INFERENCE,
  PIPER_XIAOYA_MODEL_PATH,
  PIPER_XIAOYA_SAMPLE_RATE,
} from "./config";
import { fetchPiperAssetWithCache } from "./model-cache";
import type {
  PiperVoiceConfig,
  PiperWorkerRequest,
  PiperWorkerResponse,
} from "./types";

type OrtModule = typeof import("onnxruntime-web/wasm");
type PinyinFn = typeof import("pinyin-pro").pinyin;

interface WorkerRuntime {
  ort: OrtModule;
  pinyin: PinyinFn;
  session: import("onnxruntime-web/wasm").InferenceSession;
  config: PiperVoiceConfig;
}

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let runtimePromise: Promise<WorkerRuntime> | null = null;
let runtimeInstance: WorkerRuntime | null = null;
let initAbortController: AbortController | null = null;
const cancelledRequestIds = new Set<number>();

function postMessageSafe(message: PiperWorkerResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    workerScope.postMessage(message, transfer);
  } else {
    workerScope.postMessage(message);
  }
}

async function ensureRuntime(
  customBaseUrl?: string,
  requestId?: number,
): Promise<WorkerRuntime> {
  if (runtimeInstance) {
    return runtimeInstance;
  }
  if (runtimePromise) {
    return runtimePromise;
  }

  initAbortController = new AbortController();
  const signal = initAbortController.signal;

  runtimePromise = (async () => {
    // Load onnxruntime-web/wasm & pinyin-pro ONLY inside the Web Worker (zero main-bundle impact)
    const [ort, pinyinMod] = await Promise.all([
      import("onnxruntime-web/wasm"),
      import("pinyin-pro"),
    ]);

    // Use self-hosted WASM binaries synced to /ort/ by scripts/sync-static-assets.mjs
    // Single-threaded WASM avoids requiring COOP/COEP SharedArrayBuffer headers.
    ort.env.wasm.wasmPaths = "/ort/";
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;

    const configBytes = await fetchPiperAssetWithCache(PIPER_XIAOYA_CONFIG_PATH, {
      asset: "config",
      customBaseUrl,
      signal,
      onProgress: (progress) => {
        postMessageSafe({ type: "progress", requestId, progress });
      },
    });
    const configText = new TextDecoder("utf-8").decode(configBytes);
    const config = JSON.parse(configText) as PiperVoiceConfig;

    const modelBytes = await fetchPiperAssetWithCache(PIPER_XIAOYA_MODEL_PATH, {
      asset: "model",
      customBaseUrl,
      signal,
      onProgress: (progress) => {
        postMessageSafe({ type: "progress", requestId, progress });
      },
    });

    const session = await ort.InferenceSession.create(modelBytes, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });

    const created: WorkerRuntime = {
      ort,
      pinyin: pinyinMod.pinyin,
      session,
      config,
    };
    runtimeInstance = created;
    postMessageSafe({
      type: "ready",
      sampleRate: config.audio?.sample_rate ?? PIPER_XIAOYA_SAMPLE_RATE,
    });
    return created;
  })().catch((err) => {
    runtimePromise = null;
    runtimeInstance = null;
    throw err;
  });

  return runtimePromise;
}

async function synthesizeSentence(
  runtime: WorkerRuntime,
  sentence: string,
  rate: number,
): Promise<Float32Array | null> {
  const { ort, pinyin, session, config } = runtime;
  const phonemes = phonemizeChineseSentence(sentence, (s) =>
    pinyin(s, {
      toneType: "num",
      type: "array",
      v: true,
      nonZh: "consecutive",
    }),
  );

  if (phonemes.length === 0) {
    return null;
  }

  const idMap = config.phoneme_id_map ?? PHONEME_TO_ID;
  const ids = phonemesToIds(phonemes, idMap);
  if (ids.length <= 2) {
    return null;
  }

  const safeRate = Math.min(2.0, Math.max(0.5, Number.isFinite(rate) ? rate : 1.0));
  const noiseScale = config.inference?.noise_scale ?? PIPER_XIAOYA_DEFAULT_INFERENCE.noise_scale;
  const baseLengthScale =
    config.inference?.length_scale ?? PIPER_XIAOYA_DEFAULT_INFERENCE.length_scale;
  const noiseW = config.inference?.noise_w ?? PIPER_XIAOYA_DEFAULT_INFERENCE.noise_w;
  const lengthScale = baseLengthScale / safeRate;

  const inputData = BigInt64Array.from(ids, (id) => BigInt(id));
  const inputLengthsData = BigInt64Array.from([BigInt(ids.length)]);
  const scalesData = new Float32Array([noiseScale, lengthScale, noiseW]);

  const feeds: Record<string, import("onnxruntime-web/wasm").Tensor> = {
    input: new ort.Tensor("int64", inputData, [1, ids.length]),
    input_lengths: new ort.Tensor("int64", inputLengthsData, [1]),
    scales: new ort.Tensor("float32", scalesData, [3]),
  };

  const results = await session.run(feeds);
  const outputName = session.outputNames[0] ?? "output";
  const outputTensor = results[outputName];
  if (!outputTensor || !outputTensor.data) {
    return null;
  }

  // Copy into a standalone transferable Float32Array (never transfer WASM heap directly)
  const rawAudio = outputTensor.data as Float32Array;
  const pcm = new Float32Array(rawAudio.length);
  pcm.set(rawAudio);

  // Release tensor memory if supported
  if (typeof outputTensor.dispose === "function") {
    outputTensor.dispose();
  }

  return pcm;
}

workerScope.onmessage = async (event: MessageEvent<PiperWorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === "cancel") {
    if (typeof msg.requestId === "number") {
      cancelledRequestIds.add(msg.requestId);
    }
    if (!runtimeInstance && initAbortController) {
      initAbortController.abort();
      initAbortController = null;
      runtimePromise = null;
    }
    return;
  }

  if (msg.type === "init") {
    try {
      await ensureRuntime(msg.customBaseUrl);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      postMessageSafe({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to initialize Piper TTS",
      });
    }
    return;
  }

  if (msg.type === "synthesize") {
    const { requestId, text, rate, customBaseUrl } = msg;
    try {
      const runtime = await ensureRuntime(customBaseUrl, requestId);
      if (cancelledRequestIds.has(requestId)) {
        cancelledRequestIds.delete(requestId);
        return;
      }

      const sentences = splitIntoSentences(text);
      const sampleRate = runtime.config.audio?.sample_rate ?? PIPER_XIAOYA_SAMPLE_RATE;

      for (let i = 0; i < sentences.length; i += 1) {
        if (cancelledRequestIds.has(requestId)) {
          cancelledRequestIds.delete(requestId);
          return;
        }
        const audio = await synthesizeSentence(runtime, sentences[i], rate);
        if (cancelledRequestIds.has(requestId)) {
          cancelledRequestIds.delete(requestId);
          return;
        }
        if (audio && audio.length > 0) {
          postMessageSafe(
            {
              type: "chunk",
              requestId,
              audio,
              sampleRate,
              sentenceIndex: i,
              totalSentences: sentences.length,
            },
            [audio.buffer],
          );
        }
      }

      if (!cancelledRequestIds.has(requestId)) {
        postMessageSafe({ type: "done", requestId });
      } else {
        cancelledRequestIds.delete(requestId);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      postMessageSafe({
        type: "error",
        requestId,
        message: err instanceof Error ? err.message : "Piper synthesis failed",
      });
    }
  }
};
