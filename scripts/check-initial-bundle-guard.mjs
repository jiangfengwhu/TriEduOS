#!/usr/bin/env node
/**
 * CI & local initial-load bundle guard.
 * Run after `npm run build` to verify that:
 * 1. `dist/client/index.html` `<script>` and `<link rel="modulepreload">` tags do not
 *    reference heavy lazy-only vendor chunks (e.g. vendor-pptxgenjs, vendor-pdfjs,
 *    vendor-docx, vendor-mammoth, markdown-vendor).
 * 2. Top-level static imports of the entry `dist/client/assets/index-*.js` chunk
 *    (and transitively preloaded initial chunks) do not statically pull in any
 *    forbidden heavy lazy-only chunks.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const DIST_CLIENT_DIR = path.resolve(process.cwd(), "dist/client");
const INDEX_HTML_PATH = path.join(DIST_CLIENT_DIR, "index.html");
const ASSETS_DIR = path.join(DIST_CLIENT_DIR, "assets");

const FORBIDDEN_INITIAL_CHUNK_PREFIXES = [
  "vendor-pptxgenjs",
  "vendor-pdfjs",
  "vendor-docx",
  "vendor-mammoth",
  "markdown-vendor",
  "vendor-radix",
  "icons-vendor",
  "vendor-cmdk",
];

// Baseline before lazy WorkspaceDirtyLeaveDialog + Radix/Lucide split was 281.37 KB gzip.
const MAX_INITIAL_JS_GZIP_BYTES = 240 * 1024;

if (!fs.existsSync(INDEX_HTML_PATH) || !fs.existsSync(ASSETS_DIR)) {
  console.error(
    `[check-initial-bundle-guard] ERROR: Build output not found in ${DIST_CLIENT_DIR}\n` +
      `Run "npm run build" before running "npm run check:initial-bundle".`,
  );
  process.exit(1);
}

const html = fs.readFileSync(INDEX_HTML_PATH, "utf8");

/**
 * Extract `<script ... src="...">` and `<link ... rel="modulepreload" ... href="...">`
 * asset references from index.html.
 */
function extractHtmlInitialAssets(indexHtml) {
  const scriptSrcs = [];
  const modulePreloads = [];

  for (const match of indexHtml.matchAll(/<script\b([^>]*)>/gi)) {
    const attrs = match[1];
    const srcMatch = attrs.match(/\bsrc=["']([^"']+)["']/i);
    if (srcMatch) {
      scriptSrcs.push(srcMatch[1]);
    }
  }

  for (const match of indexHtml.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = match[1];
    const relMatch = attrs.match(/\brel=["']([^"']+)["']/i);
    if (!relMatch || relMatch[1].toLowerCase() !== "modulepreload") continue;
    const hrefMatch = attrs.match(/\bhref=["']([^"']+)["']/i);
    if (hrefMatch) {
      modulePreloads.push(hrefMatch[1]);
    }
  }

  return { scriptSrcs, modulePreloads };
}

/**
 * Extract static ESM import specifiers from a Rollup/Vite JS bundle.
 * Matches `import{...}from"./foo.js"`, `import x from "./foo.js"`, and `import"./foo.js"`,
 * while ignoring dynamic `import("./foo.js")` calls.
 */
function extractStaticImports(jsCode) {
  const imports = new Set();
  const staticImportRe =
    /(?:^|[;\n}])\s*import(?:\s*[\w*{][^;]*?\bfrom\s*|\s*)["'](\.\/[^"']+\.js)["']/g;
  for (const match of jsCode.matchAll(staticImportRe)) {
    imports.add(match[1]);
  }
  return [...imports];
}

function getForbiddenMatch(assetRef) {
  const baseName = path.basename(assetRef);
  return FORBIDDEN_INITIAL_CHUNK_PREFIXES.find(
    (prefix) => baseName === `${prefix}.js` || baseName.startsWith(`${prefix}-`),
  );
}

const { scriptSrcs, modulePreloads } = extractHtmlInitialAssets(html);

const entryScriptRefs = scriptSrcs.filter((src) => /\/assets\/index-[^/]+\.js$/.test(src));
if (entryScriptRefs.length === 0) {
  console.error(
    `[check-initial-bundle-guard] ERROR: No entry /assets/index-*.js <script> found in ${INDEX_HTML_PATH}.`,
  );
  process.exit(1);
}

const violations = [];

for (const src of scriptSrcs) {
  const forbidden = getForbiddenMatch(src);
  if (forbidden) {
    violations.push(`index.html <script> references forbidden chunk "${forbidden}": ${src}`);
  }
}

for (const href of modulePreloads) {
  const forbidden = getForbiddenMatch(href);
  if (forbidden) {
    violations.push(
      `index.html <link rel="modulepreload"> references forbidden chunk "${forbidden}": ${href}`,
    );
  }
}

// Inspect top-level static imports starting from entry script(s) and all preloaded JS chunks
const initialJsFiles = new Set();
for (const ref of [...entryScriptRefs, ...modulePreloads]) {
  if (ref.endsWith(".js")) {
    initialJsFiles.add(path.basename(ref));
  }
}

const inspectedFiles = new Set();
const queue = [...initialJsFiles];

while (queue.length > 0) {
  const fileName = queue.shift();
  if (inspectedFiles.has(fileName)) continue;
  inspectedFiles.add(fileName);

  const fullPath = path.join(ASSETS_DIR, fileName);
  if (!fs.existsSync(fullPath)) {
    violations.push(`Referenced initial asset file does not exist: ${fullPath}`);
    continue;
  }

  const code = fs.readFileSync(fullPath, "utf8");
  const staticImports = extractStaticImports(code);

  for (const spec of staticImports) {
    const importedFile = path.basename(spec);
    const forbidden = getForbiddenMatch(importedFile);
    if (forbidden) {
      violations.push(
        `Initial chunk "${fileName}" statically imports forbidden chunk "${forbidden}" (${spec})`,
      );
    }
    if (!inspectedFiles.has(importedFile)) {
      queue.push(importedFile);
    }
  }
}

let totalRawBytes = 0;
let totalGzipBytes = 0;

for (const fileName of [...inspectedFiles].sort()) {
  const fullPath = path.join(ASSETS_DIR, fileName);
  if (!fs.existsSync(fullPath)) continue;
  const content = fs.readFileSync(fullPath);
  const gzipBytes = zlib.gzipSync(content).length;
  totalRawBytes += content.length;
  totalGzipBytes += gzipBytes;
  console.log(
    `[check-initial-bundle-guard] initial JS ${fileName}: raw=${content.length} B (${(content.length / 1024).toFixed(2)} KB), ` +
      `gzip=${gzipBytes} B (${(gzipBytes / 1024).toFixed(2)} KB)`,
  );
}

if (totalGzipBytes > MAX_INITIAL_JS_GZIP_BYTES) {
  violations.push(
    `Initial JS total gzip size ${(totalGzipBytes / 1024).toFixed(2)} KB exceeds budget ${(MAX_INITIAL_JS_GZIP_BYTES / 1024).toFixed(2)} KB`,
  );
}

// Verify stamp-*.js chunks do not statically import vendor-cmdk or other forbidden chunks
const stampChunks = fs
  .readdirSync(ASSETS_DIR)
  .filter((name) => /^stamp-[^/]+\.js$/.test(name))
  .sort();

for (const stampFile of stampChunks) {
  const stampCode = fs.readFileSync(path.join(ASSETS_DIR, stampFile), "utf8");
  const stampStaticImports = extractStaticImports(stampCode);
  for (const spec of stampStaticImports) {
    const importedFile = path.basename(spec);
    const forbidden = getForbiddenMatch(importedFile);
    if (forbidden) {
      violations.push(
        `Stamp chunk "${stampFile}" statically imports forbidden chunk "${forbidden}" (${spec})`,
      );
    }
  }
}

if (violations.length > 0) {
  console.error(`[check-initial-bundle-guard] FAIL: Initial bundle guard violations detected:`);
  for (const item of violations) {
    console.error(`  - ${item}`);
  }
  console.error(
    `Check resolveManualChunk in vite.config.ts (ensure vite/preload-helper and commonjsHelpers stay in "react-vendor") ` +
      `and verify heavy vendor libraries remain dynamically imported.`,
  );
  process.exit(1);
}

console.log(
  `[check-initial-bundle-guard] PASS: ${inspectedFiles.size} initial JS chunks verified clean ` +
    `(total raw=${(totalRawBytes / 1024).toFixed(2)} KB, gzip=${(totalGzipBytes / 1024).toFixed(2)} KB / ` +
    `budget=${(MAX_INITIAL_JS_GZIP_BYTES / 1024).toFixed(2)} KB; ` +
    `forbidden: ${FORBIDDEN_INITIAL_CHUNK_PREFIXES.join(", ")}).`,
);
