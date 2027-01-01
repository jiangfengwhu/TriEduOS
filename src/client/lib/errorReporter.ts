import { isAbortLikeError } from "./abort";

declare const __APP_RELEASE__: string | undefined;

export interface ErrorReporterContext {
  role?: "teacher" | "student" | "parent" | "admin" | "anonymous";
  route?: string;
  activeTab?: string;
  locale?: string;
  authenticated?: boolean;
}

export interface ClientErrorEvent {
  eventId: string;
  requestId?: string;
  errorType: string;
  message: string;
  stack?: string;
  componentStack?: string;
  route: string;
  releaseVersion: string;
  httpStatus?: number;
  metadata?: Record<string, unknown>;
}

export interface ReportErrorInput {
  error?: unknown;
  errorType?: string;
  message?: string;
  stack?: string;
  componentStack?: string;
  route?: string;
  requestId?: string;
  httpStatus?: number;
  metadata?: Record<string, unknown>;
}

export interface ReportApiErrorInput {
  path: string;
  method?: string;
  status?: number;
  code?: string;
  message: string;
  requestId?: string;
  durationMs?: number;
  error?: unknown;
}

export interface ErrorReporterOptions {
  endpoint?: string;
  flushIntervalMs?: number;
  maxEventsPerMinute?: number;
  maxBatchSize?: number;
  maxBatchBytes?: number;
  maxQueueSize?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  maxRetryAttempts?: number;
  dedupWindowMs?: number;
  preloadReloadCooldownMs?: number;
  onPreloadReload?: () => void;
}

function resolveDefaultEndpoint(): string {
  const rawBase =
    (import.meta as { env?: { VITE_API_BASE_URL?: string } }).env?.VITE_API_BASE_URL || "/api";
  const normalizedBase = rawBase.replace(/\/+$/, "") || "/api";
  return `${normalizedBase}/v1/telemetry/client-errors`;
}

const DEFAULT_ENDPOINT = resolveDefaultEndpoint();
const DEFAULT_FLUSH_INTERVAL_MS = 2000;
const DEFAULT_MAX_EVENTS_PER_MINUTE = 10;
const DEFAULT_MAX_BATCH_SIZE = 20;
export const DEFAULT_ANON_MAX_BATCH_SIZE = 5;
export const MAX_TELEMETRY_BATCH_BYTES = 28 * 1024; // 28 KiB (< 32 KiB backend limit)
export const DEFAULT_MAX_QUEUE_SIZE = 50;
const DEFAULT_RETRY_BASE_DELAY_MS = 2000;
const DEFAULT_RETRY_MAX_DELAY_MS = 30_000;
const DEFAULT_MAX_RETRY_ATTEMPTS = 3;
const DEFAULT_DEDUP_WINDOW_MS = 10_000;
const DEFAULT_PRELOAD_RELOAD_COOLDOWN_MS = 60_000;
const PRELOAD_RELOAD_STORAGE_KEY = "triedu:preload-reload-ts";
const MAX_MESSAGE_LEN = 1500;
const MAX_STACK_LEN = 6000;
const MAX_SANITIZE_DEPTH = 6;
const MAX_SANITIZE_KEYS = 20;
const MAX_SANITIZE_ARRAY_ITEMS = 20;
const MAX_DEDUP_FINGERPRINTS = 200;

const SENSITIVE_KEY_PATTERN =
  /password|passwd|pwd|jwt|token|secret|authorization|set-cookie|cookie|api[-_]?key|email|phone|mobile|tel|cellphone|id[-_]?card|credential|session[-_]?id|sid|csrf|xsrf|join[-_]?code|link[-_]?code|invite[-_]?code|claim[-_]?code|school[-_]?code|class[-_]?code|student[-_]?no/i;

const RE_BEARER = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const RE_JWT = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g;
const RE_API_KEY = /\b(?:sk-[A-Za-z0-9_-]{12,}|re_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z\-_]{20,})\b/g;
const RE_JSON_KV_SECRET =
  /("(?:api[-_]?key|access[-_]?token|refresh[-_]?token|reset[-_]?token|jwt|token|password|passwd|pwd|secret|authorization|set-cookie|cookie|session[-_]?id|sid|csrf|xsrf|join[-_]?code|link[-_]?code|invite[-_]?code|claim[-_]?code|school[-_]?code|class[-_]?code|student[-_]?no|credential|email|phone|mobile|tel|cellphone|id[-_]?card)"\s*:\s*")([^"]*)(")/gi;
const RE_JSON_NUM_SECRET =
  /("(?:student[-_]?no|phone|mobile|tel|cellphone|link[-_]?code|invite[-_]?code|join[-_]?code|claim[-_]?code|school[-_]?code|class[-_]?code|id[-_]?card)"\s*:\s*)(\d+)/gi;
const RE_KV_SECRET =
  /\b(api[-_]?key|access[-_]?token|refresh[-_]?token|reset[-_]?token|jwt|token|password|passwd|pwd|secret|authorization|set-cookie|cookie|session[-_]?id|sid|csrf|xsrf|join[-_]?code|link[-_]?code|invite[-_]?code|claim[-_]?code|school[-_]?code|class[-_]?code|student[-_]?no|credential)\s*([:=])\s*([^\s&,;"'\])}]+)/gi;
const RE_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const RE_CN_PHONE = /(^|[^0-9])(1[3-9]\d{9})(?=$|[^0-9])/g;
const RE_CN_IDCARD =
  /(^|[^0-9])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[0-9Xx])(?=$|[^0-9])/g;

const RE_NORM_UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const RE_NORM_HEX_ID = /\b[a-z]{2,6}_[0-9a-f]{8,}\b/gi;
const RE_NORM_NUM = /\b\d{4,}\b/g;

interface ResolvedErrorReporterConfig {
  endpoint: string;
  flushIntervalMs: number;
  maxEventsPerMinute: number;
  maxBatchSize: number;
  maxBatchBytes: number;
  maxQueueSize: number;
  retryBaseDelayMs: number;
  retryMaxDelayMs: number;
  maxRetryAttempts: number;
  dedupWindowMs: number;
  preloadReloadCooldownMs: number;
  onPreloadReload?: () => void;
}

let config: ResolvedErrorReporterConfig = {
  endpoint: DEFAULT_ENDPOINT,
  flushIntervalMs: DEFAULT_FLUSH_INTERVAL_MS,
  maxEventsPerMinute: DEFAULT_MAX_EVENTS_PER_MINUTE,
  maxBatchSize: DEFAULT_MAX_BATCH_SIZE,
  maxBatchBytes: MAX_TELEMETRY_BATCH_BYTES,
  maxQueueSize: DEFAULT_MAX_QUEUE_SIZE,
  retryBaseDelayMs: DEFAULT_RETRY_BASE_DELAY_MS,
  retryMaxDelayMs: DEFAULT_RETRY_MAX_DELAY_MS,
  maxRetryAttempts: DEFAULT_MAX_RETRY_ATTEMPTS,
  dedupWindowMs: DEFAULT_DEDUP_WINDOW_MS,
  preloadReloadCooldownMs: DEFAULT_PRELOAD_RELOAD_COOLDOWN_MS,
};

let currentContext: ErrorReporterContext = {
  role: "anonymous",
  route: "/",
  authenticated: false,
};

let queue: ClientErrorEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAttempts = 0;
let recentTimestamps: number[] = [];
const recentFingerprints = new Map<string, number>();
let reportedBoundaryErrors = new WeakSet<object>();
let initialized = false;
let teardownListeners: (() => void) | null = null;

export function markErrorReportedByBoundary(error: unknown): void {
  if (error !== null && (typeof error === "object" || typeof error === "function")) {
    reportedBoundaryErrors.add(error as object);
  }
}

export function isErrorReportedByBoundary(error: unknown): boolean {
  if (error !== null && (typeof error === "object" || typeof error === "function")) {
    return reportedBoundaryErrors.has(error as object);
  }
  return false;
}

export function getAppRelease(): string {
  try {
    if (typeof __APP_RELEASE__ === "string" && __APP_RELEASE__.trim()) {
      return __APP_RELEASE__.trim();
    }
  } catch {
    // ignore
  }
  const envRelease = (import.meta as { env?: { VITE_APP_RELEASE?: string } }).env?.VITE_APP_RELEASE;
  if (typeof envRelease === "string" && envRelease.trim()) {
    return envRelease.trim();
  }
  return "dev";
}

export function generateEventId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `evt_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    }
  } catch {
    // fallback below
  }
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `evt_${ts}${rand}`.slice(0, 24);
}

export function sanitizeErrorText(raw: string, maxLen = MAX_MESSAGE_LEN): string {
  if (!raw) return "";
  let out = raw
    .replace(RE_BEARER, "Bearer [REDACTED]")
    .replace(RE_JWT, "[REDACTED_JWT]")
    .replace(RE_API_KEY, "[REDACTED_KEY]")
    .replace(RE_JSON_KV_SECRET, "$1[REDACTED]$3")
    .replace(RE_JSON_NUM_SECRET, '$1"[REDACTED]"')
    .replace(RE_KV_SECRET, "$1$2[REDACTED]")
    .replace(RE_EMAIL, "[REDACTED_EMAIL]")
    .replace(RE_CN_PHONE, "$1[REDACTED_PHONE]")
    .replace(RE_CN_IDCARD, "$1[REDACTED_IDCARD]");
  if (maxLen > 0 && out.length > maxLen) {
    out = `${out.slice(0, maxLen)}...[truncated]`;
  }
  return out;
}

const RE_SHARE_PATH_TOKEN = /(\/(?:api\/public\/)?share\/)([^/?#]+)/gi;

function sanitizeSharePathTokens(path: string): string {
  return path.replace(RE_SHARE_PATH_TOKEN, "$1[REDACTED]");
}

export function sanitizeUrl(rawUrl: string): string {
  if (!rawUrl) return "/";
  try {
    const base =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "https://trieduos.local";
    const parsed = new URL(rawUrl, base);
    const params = new URLSearchParams(parsed.search);
    for (const [k, v] of Array.from(params.entries())) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        params.set(k, "[REDACTED]");
      } else {
        params.set(k, sanitizeErrorText(v, 128));
      }
    }
    const qs = params.toString();
    const pathPart = sanitizeErrorText(sanitizeSharePathTokens(parsed.pathname || "/"), 256);
    return qs ? `${pathPart}?${qs}` : pathPart;
  } catch {
    return sanitizeErrorText(sanitizeSharePathTokens(rawUrl), 256);
  }
}

function sanitizeMetadataValue(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (
      depth < MAX_SANITIZE_DEPTH &&
      ((trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]")))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object") {
          const sanitizedParsed = sanitizeMetadataValue(parsed, depth + 1, seen);
          return sanitizeErrorText(JSON.stringify(sanitizedParsed), 512);
        }
      } catch {
        // fall through to plain string sanitization
      }
    }
    return sanitizeErrorText(value, 512);
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "[Invalid Date]" : value.toISOString();
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeErrorText(value.message, 256),
    };
  }
  if (typeof value === "object") {
    if (seen.has(value)) {
      return "[CIRCULAR]";
    }
    if (depth >= MAX_SANITIZE_DEPTH) {
      return "[MAX_DEPTH]";
    }
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        const items: unknown[] = [];
        const limit = Math.min(value.length, MAX_SANITIZE_ARRAY_ITEMS);
        for (let i = 0; i < limit; i++) {
          items.push(sanitizeMetadataValue(value[i], depth + 1, seen));
        }
        return items;
      }

      const objOut: Record<string, unknown> = {};
      let keyCount = 0;
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (keyCount >= MAX_SANITIZE_KEYS) break;
        if (v === undefined) continue;
        keyCount++;
        if (SENSITIVE_KEY_PATTERN.test(k)) {
          objOut[k] = "[REDACTED]";
        } else {
          objOut[k] = sanitizeMetadataValue(v, depth + 1, seen);
        }
      }
      return objOut;
    } catch {
      return "[UNSERIALIZABLE]";
    } finally {
      seen.delete(value);
    }
  }
  return undefined;
}

export function sanitizeMetadata(meta?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const sanitized = sanitizeMetadataValue(meta, 0, new WeakSet<object>());
  if (!sanitized || typeof sanitized !== "object" || Array.isArray(sanitized)) {
    return undefined;
  }
  const record = sanitized as Record<string, unknown>;
  return Object.keys(record).length > 0 ? record : undefined;
}

export function computeErrorFingerprint(errorType: string, message: string, stack?: string): string {
  const normMsg = sanitizeErrorText(message, 256)
    .replace(RE_NORM_UUID, "<uuid>")
    .replace(RE_NORM_HEX_ID, "<id>")
    .replace(RE_NORM_NUM, "<num>")
    .replace(/\s+/g, " ")
    .trim();
  const topFrame = (stack ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith("at ") || line.includes(".ts") || line.includes(".js")) ?? "";
  return `${errorType}|${normMsg}|${topFrame.slice(0, 120)}`;
}

export function isTelemetrySelfPath(pathOrUrl: string): boolean {
  return pathOrUrl.includes("/telemetry/client-errors");
}

function extractRequestIdFromError(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const candidate = err as { requestId?: unknown; details?: { requestId?: unknown } };
  if (typeof candidate.requestId === "string" && candidate.requestId.trim()) {
    return candidate.requestId.trim();
  }
  if (typeof candidate.details?.requestId === "string" && candidate.details.requestId.trim()) {
    return candidate.details.requestId.trim();
  }
  return undefined;
}

function shouldDropByDedupOrRateLimit(fingerprint: string, now: number): boolean {
  // Prune expired dedup entries
  for (const [fp, ts] of recentFingerprints.entries()) {
    if (now - ts >= config.dedupWindowMs) {
      recentFingerprints.delete(fp);
    }
  }
  const lastSeen = recentFingerprints.get(fingerprint);
  if (lastSeen !== undefined && now - lastSeen < config.dedupWindowMs) {
    return true;
  }

  // Sliding 60-second window rate limit
  recentTimestamps = recentTimestamps.filter((ts) => now - ts < 60_000);
  if (recentTimestamps.length >= config.maxEventsPerMinute) {
    return true;
  }

  recentFingerprints.set(fingerprint, now);
  if (recentFingerprints.size > MAX_DEDUP_FINGERPRINTS) {
    const oldestKey = recentFingerprints.keys().next().value;
    if (oldestKey !== undefined) {
      recentFingerprints.delete(oldestKey);
    }
  }
  recentTimestamps.push(now);
  return false;
}

function getEffectiveMaxBatchSize(): number {
  const configured = Math.max(1, config.maxBatchSize);
  if (!currentContext.authenticated) {
    return Math.min(configured, DEFAULT_ANON_MAX_BATCH_SIZE);
  }
  return configured;
}

function enqueueEvents(events: ClientErrorEvent[], prepend = false): void {
  if (events.length === 0) return;
  const maxQueueSize = Math.max(1, config.maxQueueSize);
  const combined = prepend ? [...events, ...queue] : [...queue, ...events];
  if (combined.length > maxQueueSize) {
    queue = combined.slice(combined.length - maxQueueSize);
  } else {
    queue = combined;
  }
}

function scheduleFlush(): void {
  if (flushTimer !== null || retryTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushErrorReports(false);
  }, config.flushIntervalMs);
}

function scheduleRetryFlush(): void {
  if (retryTimer !== null) return;
  if (retryAttempts >= config.maxRetryAttempts) return;
  const delay = Math.min(
    config.retryMaxDelayMs,
    config.retryBaseDelayMs * 2 ** retryAttempts,
  );
  retryAttempts += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    flushErrorReports(false);
  }, delay);
}

function requeueFailedEvents(events: ClientErrorEvent[]): void {
  if (events.length === 0) return;
  enqueueEvents(events, true);
  scheduleRetryFlush();
}

export function getErrorReporterContext(): Readonly<ErrorReporterContext> {
  return { ...currentContext };
}

export function setErrorReporterContext(partial: Partial<ErrorReporterContext>): void {
  try {
    currentContext = {
      ...currentContext,
      role: partial.role ?? currentContext.role,
      route: partial.route !== undefined ? sanitizeUrl(partial.route) : currentContext.route,
      activeTab: partial.activeTab !== undefined ? String(partial.activeTab).slice(0, 64) : currentContext.activeTab,
      locale: partial.locale !== undefined ? String(partial.locale).slice(0, 16) : currentContext.locale,
      authenticated: partial.authenticated ?? currentContext.authenticated,
    };
  } catch {
    // never throw from telemetry
  }
}

export function reportError(input: ReportErrorInput): string {
  const eventId = generateEventId();
  try {
    if (isAbortLikeError(input.error)) {
      return eventId;
    }

    const errObj = input.error instanceof Error ? input.error : undefined;
    const errorType = (input.errorType || errObj?.name || "ClientError").slice(0, 64);
    const rawMsg =
      input.message ||
      errObj?.message ||
      (typeof input.error === "string" ? input.error : "Unknown client error");
    const message = sanitizeErrorText(rawMsg, MAX_MESSAGE_LEN);
    const stack = sanitizeErrorText(input.stack || errObj?.stack || "", MAX_STACK_LEN);
    const componentStack = input.componentStack
      ? sanitizeErrorText(input.componentStack, 2000)
      : undefined;

    const currentPath =
      input.route ??
      currentContext.route ??
      (typeof window !== "undefined" ? window.location.pathname : "/");
    const route = sanitizeUrl(currentPath);

    if (isTelemetrySelfPath(route) || isTelemetrySelfPath(message)) {
      return eventId;
    }

    const fingerprint = computeErrorFingerprint(errorType, message, stack);
    if (shouldDropByDedupOrRateLimit(fingerprint, Date.now())) {
      return eventId;
    }

    const requestId = input.requestId || extractRequestIdFromError(input.error);
    const mergedMeta: Record<string, unknown> = {
      ...(input.metadata ?? {}),
      ...(currentContext.activeTab ? { activeTab: currentContext.activeTab } : {}),
      ...(currentContext.locale ? { locale: currentContext.locale } : {}),
      ...(currentContext.role ? { role: currentContext.role } : {}),
    };

    const event: ClientErrorEvent = {
      eventId,
      ...(requestId ? { requestId: requestId.slice(0, 128) } : {}),
      errorType,
      message,
      ...(stack ? { stack } : {}),
      ...(componentStack ? { componentStack } : {}),
      route,
      releaseVersion: getAppRelease(),
      ...(typeof input.httpStatus === "number" ? { httpStatus: input.httpStatus } : {}),
      metadata: sanitizeMetadata(mergedMeta),
    };

    enqueueEvents([event], false);
    if (queue.length >= getEffectiveMaxBatchSize() && retryTimer === null) {
      flushErrorReports(false);
    } else {
      scheduleFlush();
    }
  } catch {
    // Telemetry must never break application code
  }
  return eventId;
}

export function reportClientError(input: ReportErrorInput): string {
  return reportError(input);
}

export interface ReactRootErrorInfo {
  componentStack?: string;
  errorBoundary?: unknown;
}

export function createReactRootErrorHandlers() {
  const reportReactRootError = (
    errorType: "ReactUncaughtError" | "ReactCaughtError" | "ReactRecoverableError",
    error: unknown,
    componentStack?: string,
  ) => {
    try {
      const errObj = error instanceof Error ? error : undefined;
      reportClientError({
        error,
        errorType,
        message: errObj?.message || (typeof error === "string" ? error : `Unhandled ${errorType}`),
        stack: errObj?.stack,
        componentStack,
        metadata: { reactHook: errorType },
      });
    } catch {
      // Telemetry must never break React root error callbacks
    }
  };

  return {
    onUncaughtError: (error: unknown, errorInfo: ReactRootErrorInfo) => {
      reportReactRootError("ReactUncaughtError", error, errorInfo?.componentStack);
    },
    onCaughtError: (error: unknown, errorInfo: ReactRootErrorInfo) => {
      if (isErrorReportedByBoundary(error)) return;
      reportReactRootError("ReactCaughtError", error, errorInfo?.componentStack);
    },
    onRecoverableError: (error: unknown, errorInfo: ReactRootErrorInfo) => {
      reportReactRootError("ReactRecoverableError", error, errorInfo?.componentStack);
    },
  };
}

export function reportApiError(input: ReportApiErrorInput): string | null {
  try {
    if (isTelemetrySelfPath(input.path) || isAbortLikeError(input.error)) {
      return null;
    }
    return reportError({
      error: input.error,
      errorType: input.status && input.status >= 500 ? "ApiServerError" : "ApiNetworkError",
      message: input.message,
      route: sanitizeUrl(input.path),
      requestId: input.requestId,
      httpStatus: input.status,
      metadata: {
        method: input.method ?? "GET",
        code: input.code,
        durationMs: input.durationMs,
      },
    });
  } catch {
    return null;
  }
}

const utf8Encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

export function getUtf8ByteLength(text: string): number {
  if (!text) return 0;
  if (utf8Encoder) {
    return utf8Encoder.encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function truncateByCharBudget(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}...[truncated]`;
}

function clampEventToByteBudget(event: ClientErrorEvent, maxBytes: number): ClientErrorEvent {
  const wrapBytes = (candidate: ClientErrorEvent) =>
    getUtf8ByteLength(JSON.stringify({ events: [candidate] }));

  if (wrapBytes(event) <= maxBytes) {
    return event;
  }

  let candidate: ClientErrorEvent = { ...event };

  // Step 1: progressively shrink stack and componentStack
  for (const stackBudget of [2500, 1200, 500, 200, 0]) {
    candidate = {
      ...candidate,
      stack: candidate.stack ? truncateByCharBudget(candidate.stack, stackBudget) || undefined : undefined,
      componentStack: candidate.componentStack
        ? truncateByCharBudget(candidate.componentStack, Math.min(stackBudget, 800)) || undefined
        : undefined,
    };
    if (wrapBytes(candidate) <= maxBytes) {
      return candidate;
    }
  }

  // Step 2: drop optional metadata and shrink message
  candidate = {
    eventId: candidate.eventId,
    ...(candidate.requestId ? { requestId: candidate.requestId } : {}),
    errorType: candidate.errorType,
    message: truncateByCharBudget(candidate.message, 512),
    route: truncateByCharBudget(candidate.route, 128),
    releaseVersion: candidate.releaseVersion,
    ...(typeof candidate.httpStatus === "number" ? { httpStatus: candidate.httpStatus } : {}),
  };
  if (wrapBytes(candidate) <= maxBytes) {
    return candidate;
  }

  return {
    ...candidate,
    message: truncateByCharBudget(candidate.message, 128),
  };
}

interface TelemetryByteChunk {
  events: ClientErrorEvent[];
  payload: string;
}

function splitEventsIntoByteChunkEntries(
  events: ClientErrorEvent[],
  maxBytes = MAX_TELEMETRY_BATCH_BYTES,
  maxBatchSize = DEFAULT_MAX_BATCH_SIZE,
): TelemetryByteChunk[] {
  const effectiveMaxBytes = Math.max(512, maxBytes);
  const effectiveMaxBatch = Math.max(1, maxBatchSize);
  const chunks: TelemetryByteChunk[] = [];
  let currentBatch: ClientErrorEvent[] = [];

  for (const rawEvent of events) {
    const safeEvent = clampEventToByteBudget(rawEvent, effectiveMaxBytes);
    if (currentBatch.length > 0) {
      const candidateBatch = [...currentBatch, safeEvent];
      const candidatePayload = JSON.stringify({ events: candidateBatch });
      if (
        candidateBatch.length > effectiveMaxBatch ||
        getUtf8ByteLength(candidatePayload) > effectiveMaxBytes
      ) {
        chunks.push({
          events: currentBatch,
          payload: JSON.stringify({ events: currentBatch }),
        });
        currentBatch = [safeEvent];
        continue;
      }
      currentBatch = candidateBatch;
    } else {
      currentBatch = [safeEvent];
    }
  }

  if (currentBatch.length > 0) {
    chunks.push({
      events: currentBatch,
      payload: JSON.stringify({ events: currentBatch }),
    });
  }

  return chunks;
}

export function splitEventsIntoByteChunks(
  events: ClientErrorEvent[],
  maxBytes = MAX_TELEMETRY_BATCH_BYTES,
  maxBatchSize = DEFAULT_MAX_BATCH_SIZE,
): string[] {
  return splitEventsIntoByteChunkEntries(events, maxBytes, maxBatchSize).map((chunk) => chunk.payload);
}

function sendTelemetryPayload(
  payload: string,
  chunkEvents: ClientErrorEvent[],
  preferBeacon: boolean,
): void {
  if (
    preferBeacon &&
    typeof navigator !== "undefined" &&
    typeof navigator.sendBeacon === "function"
  ) {
    try {
      const blob = new Blob([payload], { type: "application/json" });
      const queued = navigator.sendBeacon(config.endpoint, blob);
      if (queued) {
        return;
      }
    } catch {
      // fall back to keepalive fetch
    }
  }

  if (typeof fetch === "function") {
    try {
      void fetch(config.endpoint, {
        method: "POST",
        credentials: "include",
        keepalive: true,
        headers: {
          "Content-Type": "application/json",
        },
        body: payload,
      })
        .then((res) => {
          if (res && res.ok) {
            retryAttempts = 0;
            return;
          }
          const status = res?.status ?? 0;
          if (status === 429 || status >= 500) {
            requeueFailedEvents(chunkEvents);
          }
        })
        .catch(() => {
          requeueFailedEvents(chunkEvents);
        });
    } catch {
      requeueFailedEvents(chunkEvents);
    }
  }
}

export function flushErrorReports(preferBeacon = false): void {
  try {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (queue.length === 0) return;

    const pending = queue.splice(0, queue.length);
    const chunks = splitEventsIntoByteChunkEntries(
      pending,
      config.maxBatchBytes,
      getEffectiveMaxBatchSize(),
    );
    for (const chunk of chunks) {
      sendTelemetryPayload(chunk.payload, chunk.events, preferBeacon);
    }
  } catch {
    // Never throw from telemetry flush
  }
}

export function initErrorReporter(options?: ErrorReporterOptions): () => void {
  if (options) {
    config = {
      ...config,
      ...options,
    };
  }
  if (initialized && teardownListeners) {
    return teardownListeners;
  }
  if (typeof window === "undefined") {
    return () => {};
  }

  const handleWindowError = (event: ErrorEvent | Event) => {
    try {
      if ("error" in event && (event.error || event.message)) {
        const errEv = event as ErrorEvent;
        reportError({
          error: errEv.error,
          errorType: errEv.error?.name || "WindowError",
          message: errEv.message || errEv.error?.message || "Uncaught window error",
          stack: errEv.error?.stack,
          metadata: {
            filename: errEv.filename ? sanitizeUrl(errEv.filename) : undefined,
            lineno: errEv.lineno,
            colno: errEv.colno,
          },
        });
        return;
      }

      // Resource loading error (capture phase on script/link/img)
      const target = event.target as HTMLElement | null;
      if (target && target !== (window as unknown as HTMLElement) && target.tagName) {
        const tag = target.tagName.toLowerCase();
        if (tag === "script" || tag === "link" || tag === "img") {
          const src =
            (target as HTMLScriptElement).src ||
            (target as HTMLLinkElement).href ||
            "";
          if (src && !isTelemetrySelfPath(src)) {
            reportError({
              errorType: "ResourceLoadError",
              message: `Failed to load <${tag}> resource`,
              metadata: { tag, url: sanitizeUrl(src) },
            });
          }
        }
      }
    } catch {
      // ignore
    }
  };

  const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
    try {
      const reason = event.reason;
      if (isAbortLikeError(reason)) return;
      reportError({
        error: reason,
        errorType: reason instanceof Error ? reason.name : "UnhandledRejection",
        message:
          reason instanceof Error
            ? reason.message
            : typeof reason === "string"
              ? reason
              : "Unhandled promise rejection",
        stack: reason instanceof Error ? reason.stack : undefined,
      });
    } catch {
      // ignore
    }
  };

  const handleVitePreloadError = (event: Event) => {
    try {
      const preloadEv = event as Event & { payload?: unknown; detail?: unknown };
      const errPayload = preloadEv.payload ?? preloadEv.detail;
      const errObj = errPayload instanceof Error ? errPayload : undefined;
      const now = Date.now();

      let canAutoReload = true;
      try {
        if (typeof window !== "undefined" && window.sessionStorage) {
          const lastRaw = window.sessionStorage.getItem(PRELOAD_RELOAD_STORAGE_KEY);
          const lastTs = lastRaw ? Number(lastRaw) : 0;
          if (Number.isFinite(lastTs) && lastTs > 0 && now - lastTs < config.preloadReloadCooldownMs) {
            canAutoReload = false;
          } else {
            window.sessionStorage.setItem(PRELOAD_RELOAD_STORAGE_KEY, String(now));
          }
        }
      } catch {
        // If sessionStorage is unavailable, avoid risking an infinite reload loop
        canAutoReload = false;
      }

      if (typeof event.preventDefault === "function") {
        event.preventDefault();
      }

      reportError({
        error: errPayload,
        errorType: "PreloadError",
        message: errObj?.message || "Failed to preload dynamic module chunk",
        stack: errObj?.stack,
        metadata: {
          source: "vite:preloadError",
          reloadAttempted: canAutoReload,
          reloadBlocked: !canAutoReload,
        },
      });
      flushErrorReports(true);

      if (canAutoReload) {
        if (config.onPreloadReload) {
          config.onPreloadReload();
        } else if (typeof window !== "undefined" && typeof window.location?.reload === "function") {
          window.location.reload();
        }
      }
    } catch {
      // Never throw from preload error handler
    }
  };

  const handleVisibilityChange = () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      flushErrorReports(true);
    }
  };

  const handlePageHide = () => {
    flushErrorReports(true);
  };

  const handleOnline = () => {
    retryAttempts = 0;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    flushErrorReports(false);
  };

  window.addEventListener("error", handleWindowError, true);
  window.addEventListener("unhandledrejection", handleUnhandledRejection);
  window.addEventListener("vite:preloadError", handleVitePreloadError);
  window.addEventListener("pagehide", handlePageHide);
  window.addEventListener("online", handleOnline);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }

  initialized = true;
  teardownListeners = () => {
    window.removeEventListener("error", handleWindowError, true);
    window.removeEventListener("unhandledrejection", handleUnhandledRejection);
    window.removeEventListener("vite:preloadError", handleVitePreloadError);
    window.removeEventListener("pagehide", handlePageHide);
    window.removeEventListener("online", handleOnline);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    initialized = false;
    teardownListeners = null;
  };
  return teardownListeners;
}

// Test-only reset helper to isolate state across unit tests.
export function __resetErrorReporterForTests(): void {
  if (teardownListeners) {
    teardownListeners();
  }
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  retryAttempts = 0;
  queue = [];
  recentTimestamps = [];
  recentFingerprints.clear();
  reportedBoundaryErrors = new WeakSet<object>();
  currentContext = { role: "anonymous", route: "/", authenticated: false };
  config = {
    endpoint: resolveDefaultEndpoint(),
    flushIntervalMs: DEFAULT_FLUSH_INTERVAL_MS,
    maxEventsPerMinute: DEFAULT_MAX_EVENTS_PER_MINUTE,
    maxBatchSize: DEFAULT_MAX_BATCH_SIZE,
    maxBatchBytes: MAX_TELEMETRY_BATCH_BYTES,
    maxQueueSize: DEFAULT_MAX_QUEUE_SIZE,
    retryBaseDelayMs: DEFAULT_RETRY_BASE_DELAY_MS,
    retryMaxDelayMs: DEFAULT_RETRY_MAX_DELAY_MS,
    maxRetryAttempts: DEFAULT_MAX_RETRY_ATTEMPTS,
    dedupWindowMs: DEFAULT_DEDUP_WINDOW_MS,
    preloadReloadCooldownMs: DEFAULT_PRELOAD_RELOAD_COOLDOWN_MS,
  };
}
