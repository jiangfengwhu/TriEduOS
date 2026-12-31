import { cpSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function copyIfExists(srcRel, destRel) {
  const src = path.join(rootDir, srcRel);
  const dest = path.join(rootDir, destRel);
  if (!existsSync(src)) return;
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true, force: true });
}

// Self-host PDF.js CJK CMaps for Chinese PDF parsing & rendering without external CDN
copyIfExists("node_modules/pdfjs-dist/cmaps", "public/pdfjs/cmaps");
copyIfExists("node_modules/pdfjs-dist/standard_fonts", "public/pdfjs/standard_fonts");

// Self-host ONNX Runtime Web WASM binaries for local Piper TTS Web Worker
function copyFileIfExists(srcRel, destRel) {
  const src = path.join(rootDir, srcRel);
  const dest = path.join(rootDir, destRel);
  if (!existsSync(src)) return;
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(src, dest, { force: true });
}

copyFileIfExists(
  "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
  "public/ort/ort-wasm-simd-threaded.wasm",
);
copyFileIfExists(
  "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
  "public/ort/ort-wasm-simd-threaded.mjs",
);
