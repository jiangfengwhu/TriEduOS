#!/usr/bin/env node
/**
 * TriEduOS Offline SourceMap Stack Symbolication CLI
 *
 * 将生产环境 Vite hidden SourceMap 归档（dist/sourcemaps/<release>/）
 * 与脱敏混淆堆栈还原为精确的原始源码路径、符号名与行列号。
 *
 * 用法示例：
 *   node scripts/symbolicate-stack.mjs --maps dist/sourcemaps/v1.0.0 --stack stack.txt
 *   node scripts/symbolicate-stack.mjs --maps dist/sourcemaps --release v1.0.0 --repo-root . < stack.txt
 */

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_MAP = new Map(BASE64_CHARS.split("").map((ch, idx) => [ch, idx]));

/**
 * Decode a single Base64 VLQ segment into an array of signed integers.
 * @param {string} segment
 * @returns {number[]}
 */
export function decodeVLQ(segment) {
  const values = [];
  let index = 0;
  const len = segment.length;

  while (index < len) {
    let result = 0;
    let shift = 0;
    let continuation = true;

    while (continuation) {
      if (index >= len) {
        throw new Error(`Invalid VLQ sequence: unexpected end of segment "${segment}"`);
      }
      const ch = segment[index++];
      const digit = BASE64_MAP.get(ch);
      if (digit === undefined) {
        throw new Error(`Invalid Base64 VLQ character "${ch}"`);
      }
      continuation = (digit & 32) !== 0;
      result += (digit & 31) << shift;
      shift += 5;
    }

    const isNegative = (result & 1) === 1;
    const value = result >> 1;
    values.push(isNegative ? -value : value);
  }

  return values;
}

/**
 * Parse a SourceMap v3 `mappings` string into 0-based generated line arrays.
 * Each entry: { genCol, sourceIdx, origLine, origCol, nameIdx }.
 * @param {string} mappingsStr
 */
export function parseMappings(mappingsStr) {
  const lines = [];
  if (!mappingsStr) return lines;

  let prevSource = 0;
  let prevOrigLine = 0;
  let prevOrigCol = 0;
  let prevName = 0;

  const rawLines = mappingsStr.split(";");
  for (const rawLine of rawLines) {
    const entries = [];
    let prevGenCol = 0;

    if (rawLine.length > 0) {
      const segments = rawLine.split(",");
      for (const seg of segments) {
        if (!seg) continue;
        const fields = decodeVLQ(seg);
        if (fields.length === 0) continue;

        prevGenCol += fields[0];
        if (fields.length >= 4) {
          prevSource += fields[1];
          prevOrigLine += fields[2];
          prevOrigCol += fields[3];
          let nameIdx = -1;
          if (fields.length >= 5) {
            prevName += fields[4];
            nameIdx = prevName;
          }
          entries.push({
            genCol: prevGenCol,
            sourceIdx: prevSource,
            origLine: prevOrigLine,
            origCol: prevOrigCol,
            nameIdx,
          });
        }
      }
    }

    lines.push(entries);
  }

  return lines;
}

/**
 * Normalize SourceMap `sources` entry to a clean repo-relative path.
 * @param {string} sourcePath
 * @param {string} [sourceRoot]
 */
export function normalizeSourcePath(sourcePath, sourceRoot = "") {
  let combined = sourcePath || "";
  if (combined.includes("\0") || String(sourceRoot || "").includes("\0")) {
    return "";
  }
  if (sourceRoot) {
    combined = `${sourceRoot.replace(/\/+$/, "")}/${combined.replace(/^\/+/, "")}`;
  }
  combined = combined.replace(/\\/g, "/");
  // Preserve absolute paths as-is so resolveSafeSourcePath explicitly rejects them.
  if (path.posix.isAbsolute(combined) || /^[a-zA-Z]:\//.test(combined)) {
    return path.posix.normalize(combined);
  }
  // Strip leading ../ segments typical of Vite dist/client/assets -> src/client/...
  while (combined.startsWith("../")) {
    combined = combined.slice(3);
  }
  if (combined.startsWith("./")) {
    combined = combined.slice(2);
  }
  return path.posix.normalize(combined);
}

/**
 * Resolve sourcePath inside repoRoot and reject any path traversal or absolute path escaping repoRoot.
 * @param {string} repoRoot
 * @param {string} sourcePath
 * @returns {string | null}
 */
export function resolveSafeSourcePath(repoRoot, sourcePath) {
  if (!repoRoot || !sourcePath || String(sourcePath).includes("\0")) {
    return null;
  }
  const normalized = String(sourcePath).replace(/\\/g, "/");
  if (path.posix.isAbsolute(normalized) || /^[a-zA-Z]:\//.test(normalized)) {
    return null;
  }
  const resolvedRoot = path.resolve(repoRoot);
  const candidate = path.resolve(resolvedRoot, sourcePath);
  const rel = path.relative(resolvedRoot, candidate);
  if (
    !rel ||
    rel === ".." ||
    rel.startsWith(`..${path.sep}`) ||
    rel.startsWith("../") ||
    path.isAbsolute(rel)
  ) {
    return null;
  }
  if (existsSync(candidate)) {
    try {
      const realRoot = realpathSync(resolvedRoot);
      const realCandidate = realpathSync(candidate);
      const realRel = path.relative(realRoot, realCandidate);
      if (
        !realRel ||
        realRel === ".." ||
        realRel.startsWith(`..${path.sep}`) ||
        realRel.startsWith("../") ||
        path.isAbsolute(realRel)
      ) {
        return null;
      }
    } catch {
      return null;
    }
  }
  return candidate;
}

/**
 * Lookup 1-based generated (line, column) in a parsed SourceMap v3 object.
 * @param {object} rawMap
 * @param {Array<Array<object>>} parsedLines
 * @param {number} genLine1 1-based generated line
 * @param {number} genCol1 1-based generated column
 */
export function lookupOriginalPosition(rawMap, parsedLines, genLine1, genCol1) {
  const lineIdx = genLine1 - 1;
  if (lineIdx < 0 || lineIdx >= parsedLines.length) {
    return null;
  }
  const entries = parsedLines[lineIdx];
  if (!entries || entries.length === 0) {
    return null;
  }

  const targetCol = Math.max(0, genCol1 - 1);
  // Binary search for the rightmost entry with genCol <= targetCol
  let lo = 0;
  let hi = entries.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (entries[mid].genCol <= targetCol) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best === -1) {
    best = 0;
  }

  const match = entries[best];
  const rawSource = Array.isArray(rawMap.sources) ? rawMap.sources[match.sourceIdx] : undefined;
  if (!rawSource) return null;

  const source = normalizeSourcePath(rawSource, rawMap.sourceRoot || "");
  const name =
    match.nameIdx >= 0 && Array.isArray(rawMap.names) ? (rawMap.names[match.nameIdx] ?? null) : null;
  const sourceContent =
    Array.isArray(rawMap.sourcesContent) ? (rawMap.sourcesContent[match.sourceIdx] ?? null) : null;

  return {
    source,
    line: match.origLine + 1,
    column: match.origCol + 1,
    name,
    sourceContent,
  };
}

/**
 * Parse a single browser/Vite stack frame line into { fn, file, line, column }.
 * Supports Chrome/V8 (`at fn (url:line:col)`, `at url:line:col`),
 * Firefox/Safari (`fn@url:line:col`), and bare `file:line:col`.
 * @param {string} rawLine
 */
export function parseStackLine(rawLine) {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;

  // Chrome/V8: at fnName (url:line:col)
  let m = trimmed.match(/^at\s+(.+?)\s+\((.+?):(\d+):(\d+)\)$/);
  if (m) {
    return { fn: m[1].trim(), file: m[2].trim(), line: Number(m[3]), column: Number(m[4]) };
  }

  // Chrome/V8: at url:line:col
  m = trimmed.match(/^at\s+(.+?):(\d+):(\d+)$/);
  if (m) {
    return { fn: null, file: m[1].trim(), line: Number(m[2]), column: Number(m[3]) };
  }

  // Firefox/Safari: fnName@url:line:col
  m = trimmed.match(/^([^@\s]*)@(.+?):(\d+):(\d+)$/);
  if (m) {
    return {
      fn: m[1].trim() || null,
      file: m[2].trim(),
      line: Number(m[3]),
      column: Number(m[4]),
    };
  }

  // Bare path: assets/index-abc123.js:1:2345
  m = trimmed.match(/^([^\s()]+?\.(?:m?js|cjs|jsx|ts|tsx)):(\d+):(\d+)$/);
  if (m) {
    return { fn: null, file: m[1].trim(), line: Number(m[2]), column: Number(m[3]) };
  }

  return null;
}

function isPathWithinDir(baseDir, candidatePath, allowSame = true) {
  const rel = path.relative(baseDir, candidatePath);
  if (rel === "") {
    return allowSame;
  }
  return (
    rel !== ".." &&
    !rel.startsWith(`..${path.sep}`) &&
    !rel.startsWith("../") &&
    !path.isAbsolute(rel)
  );
}

/**
 * Validate and resolve an optional `--release` subdirectory strictly inside `mapsDir`.
 * Rejects null bytes, absolute paths, Windows drive prefixes, `..` traversal, and symlinks escaping `mapsDir`.
 * @param {string} mapsDir
 * @param {string} [release]
 * @returns {string}
 */
export function resolveSafeMapsDir(mapsDir, release = "") {
  const resolvedMapsDir = path.resolve(mapsDir);
  if (!existsSync(resolvedMapsDir)) {
    throw new Error(`SourceMap directory not found: ${resolvedMapsDir}`);
  }
  const realMapsDir = realpathSync(resolvedMapsDir);

  if (!release) {
    return realMapsDir;
  }

  const rawRelease = String(release);
  if (rawRelease.includes("\0")) {
    throw new Error("Invalid --release: null byte is not allowed");
  }
  const normalizedRelease = rawRelease.replace(/\\/g, "/");
  if (
    path.isAbsolute(rawRelease) ||
    path.posix.isAbsolute(normalizedRelease) ||
    /^[a-zA-Z]:/.test(normalizedRelease)
  ) {
    throw new Error(`Invalid --release: absolute or drive-prefixed path is not allowed (${rawRelease})`);
  }
  const segments = normalizedRelease.split("/");
  if (segments.some((seg) => seg === "..")) {
    throw new Error(`Invalid --release: path traversal ("..") is not allowed (${rawRelease})`);
  }

  const candidateDir = path.resolve(resolvedMapsDir, rawRelease);
  if (!isPathWithinDir(resolvedMapsDir, candidateDir, true)) {
    throw new Error(`Invalid --release: path escapes mapsDir (${rawRelease})`);
  }
  if (!existsSync(candidateDir)) {
    throw new Error(`SourceMap directory not found: ${candidateDir}`);
  }

  const realEffectiveDir = realpathSync(candidateDir);
  if (!isPathWithinDir(realMapsDir, realEffectiveDir, true)) {
    throw new Error(`Invalid --release: resolved real path escapes mapsDir (${rawRelease})`);
  }
  if (!statSync(realEffectiveDir).isDirectory()) {
    throw new Error(`SourceMap path is not a directory: ${candidateDir}`);
  }
  return realEffectiveDir;
}

/**
 * Recursively index all `.map` files in a directory while preventing symlink escapes and directory cycles.
 * @param {string} rootDir
 */
export function indexSourceMaps(rootDir) {
  const byRelPath = new Map();
  const byBaseName = new Map();

  if (!existsSync(rootDir)) {
    return { byRelPath, byBaseName };
  }
  let realRoot;
  try {
    realRoot = realpathSync(rootDir);
  } catch {
    return { byRelPath, byBaseName };
  }
  const visitedDirs = new Set([realRoot]);

  function walk(dir) {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry);
      let lst;
      try {
        lst = lstatSync(full);
      } catch {
        continue;
      }

      let realFull;
      try {
        realFull = realpathSync(full);
      } catch {
        // Broken symlink or inaccessible target — safely skip.
        continue;
      }
      if (!isPathWithinDir(realRoot, realFull, true)) {
        // Symlink escapes rootDir — safely skip.
        continue;
      }

      let targetStat = lst;
      if (lst.isSymbolicLink()) {
        try {
          targetStat = statSync(realFull);
        } catch {
          continue;
        }
      }

      if (targetStat.isDirectory()) {
        if (visitedDirs.has(realFull)) {
          // Symlink cycle or already-indexed directory — safely skip.
          continue;
        }
        visitedDirs.add(realFull);
        walk(realFull);
      } else if (targetStat.isFile() && entry.endsWith(".map")) {
        const rel = path.relative(realRoot, realFull).replace(/\\/g, "/");
        byRelPath.set(rel, realFull);
        if (!byBaseName.has(entry)) {
          byBaseName.set(entry, realFull);
        }
      }
    }
  }

  walk(realRoot);
  return { byRelPath, byBaseName };
}

function extractAssetPath(fileSpec) {
  let clean = fileSpec.trim();
  if (clean.includes("://")) {
    try {
      clean = new URL(clean).pathname;
    } catch {
      // Fallback: strip protocol and host manually
      const idx = clean.indexOf("://");
      const rest = clean.slice(idx + 3);
      const slash = rest.indexOf("/");
      clean = slash >= 0 ? rest.slice(slash) : rest;
    }
  }
  const qIdx = clean.search(/[?#]/);
  if (qIdx >= 0) {
    clean = clean.slice(0, qIdx);
  }
  return clean.replace(/^\/+/, "");
}

function readSourceContext({ sourcePath, line, repoRoot, sourceContent, contextLines }) {
  if (contextLines <= 0) return null;
  let content = sourceContent;
  if (!content && repoRoot) {
    const candidate = resolveSafeSourcePath(repoRoot, sourcePath);
    if (candidate && existsSync(candidate) && statSync(candidate).isFile()) {
      content = readFileSync(candidate, "utf8");
    }
  }
  if (!content) return null;

  const allLines = content.split(/\r?\n/);
  const start = Math.max(1, line - contextLines);
  const end = Math.min(allLines.length, line + contextLines);
  const out = [];
  for (let ln = start; ln <= end; ln++) {
    out.push({
      line: ln,
      text: allLines[ln - 1] ?? "",
      isTarget: ln === line,
    });
  }
  return out;
}

/**
 * Symbolicate a full stack trace string against a directory of hidden `.map` files.
 * @param {object} options
 * @param {string} options.stack
 * @param {string} options.mapsDir
 * @param {string} [options.release]
 * @param {string} [options.repoRoot]
 * @param {number} [options.contextLines=3]
 */
export function symbolicateStack({
  stack,
  mapsDir,
  release = "",
  repoRoot = "",
  contextLines = 3,
}) {
  const effectiveMapsDir = resolveSafeMapsDir(mapsDir, release);

  const index = indexSourceMaps(effectiveMapsDir);
  const cache = new Map();

  function loadMap(mapFilePath) {
    if (cache.has(mapFilePath)) {
      const cached = cache.get(mapFilePath);
      if (!cached.ok) {
        throw cached.error;
      }
      return cached;
    }
    try {
      const rawMap = JSON.parse(readFileSync(mapFilePath, "utf8"));
      if (!rawMap || typeof rawMap !== "object") {
        throw new Error("Invalid SourceMap JSON object");
      }
      const parsedLines = parseMappings(typeof rawMap.mappings === "string" ? rawMap.mappings : "");
      const entry = { ok: true, rawMap, parsedLines };
      cache.set(mapFilePath, entry);
      return entry;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      cache.set(mapFilePath, { ok: false, error });
      throw error;
    }
  }

  function resolveMapFile(fileSpec) {
    const relAsset = extractAssetPath(fileSpec);
    const directKey = `${relAsset}.map`;
    if (index.byRelPath.has(directKey)) {
      return index.byRelPath.get(directKey);
    }
    const baseKey = `${path.basename(relAsset)}.map`;
    if (index.byBaseName.has(baseKey)) {
      return index.byBaseName.get(baseKey);
    }
    return null;
  }

  const frames = [];
  for (const rawLine of String(stack || "").split(/\r?\n/)) {
    const parsed = parseStackLine(rawLine);
    if (!parsed) {
      frames.push({ raw: rawLine, symbolicated: false });
      continue;
    }

    const mapFilePath = resolveMapFile(parsed.file);
    if (!mapFilePath) {
      frames.push({
        raw: rawLine,
        symbolicated: false,
        generated: parsed,
        reason: "sourcemap_not_found",
      });
      continue;
    }

    try {
      const { rawMap, parsedLines } = loadMap(mapFilePath);
      const orig = lookupOriginalPosition(rawMap, parsedLines, parsed.line, parsed.column);
      if (!orig) {
        frames.push({
          raw: rawLine,
          symbolicated: false,
          generated: parsed,
          reason: "mapping_not_found",
        });
        continue;
      }

      const context = readSourceContext({
        sourcePath: orig.source,
        line: orig.line,
        repoRoot,
        sourceContent: orig.sourceContent,
        contextLines,
      });

      frames.push({
        raw: rawLine,
        symbolicated: true,
        generated: parsed,
        original: {
          source: orig.source,
          line: orig.line,
          column: orig.column,
          name: orig.name || parsed.fn || null,
        },
        context,
      });
    } catch (err) {
      const warning = err instanceof Error ? err.message : String(err);
      console.warn(`[symbolicate-stack] failed to symbolicate frame "${rawLine.trim()}": ${warning}`);
      frames.push({
        raw: rawLine,
        symbolicated: false,
        generated: parsed,
        reason: "sourcemap_parse_error",
        warning,
      });
    }
  }

  return {
    mapsDir: effectiveMapsDir,
    mapFilesCount: index.byRelPath.size,
    frames,
  };
}

export function formatSymbolicatedOutput(result) {
  const lines = [];
  for (const frame of result.frames) {
    if (!frame.symbolicated) {
      lines.push(frame.raw);
      continue;
    }
    const { source, line, column, name } = frame.original;
    const label = name ? `${name} (${source}:${line}:${column})` : `${source}:${line}:${column}`;
    lines.push(`    at ${label}`);
    if (Array.isArray(frame.context) && frame.context.length > 0) {
      for (const ctxLine of frame.context) {
        const marker = ctxLine.isTarget ? ">" : " ";
        const num = String(ctxLine.line).padStart(5, " ");
        lines.push(`      ${marker} ${num} | ${ctxLine.text}`);
      }
    }
  }
  return lines.join("\n");
}

function parseCliArgs(argv) {
  const opts = {
    mapsDir: "",
    release: "",
    stackFile: "",
    repoRoot: "",
    contextLines: 3,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if ((arg === "--maps" || arg === "-m") && argv[i + 1]) {
      opts.mapsDir = argv[++i];
    } else if ((arg === "--release" || arg === "-r") && argv[i + 1]) {
      opts.release = argv[++i];
    } else if ((arg === "--stack" || arg === "-s") && argv[i + 1]) {
      opts.stackFile = argv[++i];
    } else if (arg === "--repo-root" && argv[i + 1]) {
      opts.repoRoot = argv[++i];
    } else if (arg === "--context" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (!Number.isNaN(parsed) && parsed >= 0) {
        opts.contextLines = parsed;
      }
    }
  }
  return opts;
}

function printUsage() {
  console.log(`TriEduOS Offline SourceMap Stack Symbolication CLI

用法:
  node scripts/symbolicate-stack.mjs --maps <dir> [--release <ver>] [--stack <file>] [--repo-root <dir>] [--context <N>] [--json]

参数:
  --maps, -m <dir>      SourceMap 归档目录（如 dist/sourcemaps/<release> 或 dist/sourcemaps）
  --release, -r <ver>   可选版本号，自动拼接到 --maps 目录下
  --stack, -s <file>    混淆错误堆栈文件路径（省略时从 stdin 读取）
  --repo-root <dir>     可选源码仓库根目录，用于附加目标行前后代码上下文
  --context <N>         代码上下文行数，默认 3（设 0 关闭）
  --json                以 JSON 格式输出还原结果
  --help, -h            显示帮助信息`);
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help || !opts.mapsDir) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }

  let stack = "";
  if (opts.stackFile) {
    stack = readFileSync(path.resolve(opts.stackFile), "utf8");
  } else {
    stack = readFileSync(0, "utf8");
  }

  const result = symbolicateStack({
    stack,
    mapsDir: opts.mapsDir,
    release: opts.release,
    repoRoot: opts.repoRoot,
    contextLines: opts.contextLines,
  });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatSymbolicatedOutput(result));
  }
}

const isMainModule =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  runCli().catch((err) => {
    console.error(`[symbolicate-stack] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
