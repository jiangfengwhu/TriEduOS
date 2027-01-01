/**
 * TriEduOS TinyASR 同源静态 AudioWorklet 处理器。
 * 采集单声道 Float32 PCM 并按 1600 采样点分块发送给主线程，
 * 通过同源脚本加载以严格满足 script-src 'self' 'wasm-unsafe-eval' 安全策略。
 */
class TriEduTinyAsrPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = [];
    this._bufferedSamples = 0;
    this._chunkSamples = 1600;
  }

  process(inputs) {
    const input = inputs && inputs[0] && inputs[0][0];
    if (!input || input.length === 0) return true;
    const copy = new Float32Array(input.length);
    copy.set(input);
    this._buffer.push(copy);
    this._bufferedSamples += copy.length;
    if (this._bufferedSamples >= this._chunkSamples) {
      const merged = new Float32Array(this._bufferedSamples);
      let offset = 0;
      for (const part of this._buffer) {
        merged.set(part, offset);
        offset += part.length;
      }
      this._buffer = [];
      this._bufferedSamples = 0;
      this.port.postMessage(merged, [merged.buffer]);
    }
    return true;
  }
}

registerProcessor("trieduos-tinyasr-pcm-processor", TriEduTinyAsrPcmProcessor);
