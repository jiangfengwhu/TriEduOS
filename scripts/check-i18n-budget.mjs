#!/usr/bin/env node
/**
 * CI & local bundle-size budget guard for the eagerly preloaded `i18n-zh` chunk.
 * Run after `npm run build` to verify that `dist/client/assets/i18n-zh-*.js`
 * stays strictly below the 10 KB (10,240 bytes) gzip budget.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const MAX_GZIP_BYTES = 10 * 1024; // 10 KB
const ASSETS_DIR = path.resolve(process.cwd(), "dist/client/assets");

if (!fs.existsSync(ASSETS_DIR)) {
  console.error(
    `[check-i18n-budget] ERROR: Build output directory not found: ${ASSETS_DIR}\n` +
      `Run "npm run build" before running "npm run check:i18n-budget".`,
  );
  process.exit(1);
}

const files = fs.readdirSync(ASSETS_DIR);
const zhChunks = files.filter((file) => /^i18n-zh-[^/]+\.js$/.test(file));

if (zhChunks.length === 0) {
  console.error(
    `[check-i18n-budget] ERROR: No i18n-zh-*.js chunk found in ${ASSETS_DIR}.\n` +
      `Check resolveManualChunk in vite.config.ts to ensure zh-CN dictionary is emitted as "i18n-zh".`,
  );
  process.exit(1);
}

let totalRawBytes = 0;
let totalGzipBytes = 0;

for (const file of zhChunks) {
  const fullPath = path.join(ASSETS_DIR, file);
  const content = fs.readFileSync(fullPath);
  const gzipBytes = zlib.gzipSync(content).length;
  totalRawBytes += content.length;
  totalGzipBytes += gzipBytes;
  console.log(
    `[check-i18n-budget] ${file}: raw=${content.length} B (${(content.length / 1024).toFixed(2)} KB), ` +
      `gzip=${gzipBytes} B (${(gzipBytes / 1024).toFixed(2)} KB)`,
  );
}

if (totalGzipBytes >= MAX_GZIP_BYTES) {
  console.error(
    `[check-i18n-budget] FAIL: i18n-zh gzip size ${totalGzipBytes} B (${(totalGzipBytes / 1024).toFixed(2)} KB) ` +
      `meets or exceeds the ${(MAX_GZIP_BYTES / 1024).toFixed(2)} KB (${MAX_GZIP_BYTES} B) budget.\n` +
      `Prune unused i18n keys or split non-critical namespaces before merging.`,
  );
  process.exit(1);
}

console.log(
  `[check-i18n-budget] PASS: i18n-zh total gzip=${totalGzipBytes} B (${(totalGzipBytes / 1024).toFixed(2)} KB) ` +
    `< ${(MAX_GZIP_BYTES / 1024).toFixed(2)} KB budget (raw=${totalRawBytes} B).`,
);
