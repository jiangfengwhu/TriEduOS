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
  dedupWindowMs?: number;
}

const DEFAULT_ENDPOINT = "/api/v1/telemetry/client-errors";
const DEFAULT_FLUSH_INTERVAL_MS = 2000;
const DEFAULT_MAX_EVENTS_PER_MINUTE = 10;
const DEFAULT_MAX_BATCH_SIZE = 20;
const DEFAULT_DEDUP_WINDOW_MS = 10_000;
const MAX_MESSAGE_LEN = 1500;
const MAX_STACK_LEN = 6000;

const SENSITIVE_KEY_PATTERN =
  /password|passwd|pwd|jwt|token|secret|authorization|cookie|api[-_]?key|email|phone|mobile|id[-_]?card|credential/i;

const RE_BEARER = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const RE_JWT = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g;
const RE_API_KEY = /\b(?:sk-[A-Za-z0-9_-]{12,}|re_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z\-_]{20,})\b/g;
const RE_KV_SECRET =
  /\b(api_?key|access_?token|refresh_?token|reset_?token|jwt|token|password|passwd|pwd|secret|authorization|cookie)\s*([:=])\s*([^\s&,;"'\])]+)/gi;
const RE_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const RE_CN_PHONE = /(^|[^0-9])(1[3-9]\d{9})(?=$|[^0-9])/g;
const RE_CN_IDCARD =
  /(^|[^0-9])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[0-9Xx])(?=$|[^0-9])/g;

const RE_NORM_UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const RE_NORM_HEX_ID = /\b[a-z]{2,6}_[0-9a-f]{8,}\b/gi;
const RE_NORM_NUM = /\b\d{4,}\b/g;

let config: Required<ErrorReporterOptions> = {
  endpoint: DEFAULT_ENDPOINT,
  flushIntervalMs: DEFAULT_FLUSH_INTERVAL_MS,
  maxEventsPerMinute: DEFAULT_MAX_EVENTS_PER_MINUTE,
  maxBatchSize: DEFAULT_MAX_BATCH_SIZE,
  dedupWindowMs: DEFAULT_DEDUP_WINDOW_MS,
};

let currentContext: ErrorReporterContext = {
  role: "anonymous",
  route: "/",
  authenticated: false,
};

let queue: ClientErrorEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let recentTimestamps: number[] = [];
const recentFingerprints = new Map<string, number>();
let initialized = false;
let teardownListeners: (() => void) | null = null;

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
    .replace(RE_KV_SECRET, "$1$2[REDACTED]")
    .replace(RE_EMAIL, "[REDACTED_EMAIL]")
    .replace(RE_CN_PHONE, "$1[REDACTED_PHONE]")
    .replace(RE_CN_IDCARD, "$1[REDACTED_IDCARD]");
  if (maxLen > 0 && out.length > maxLen) {
    out = `${out.slice(0, maxLen)}...[truncated]`;
  }
  return out;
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
    const pathPart = sanitizeErrorText(parsed.pathname || "/", 256);
    return qs ? `${pathPart}?${qs}` : pathPart;
  } catch {
    return sanitizeErrorText(rawUrl, 256);
  }
}

function sanitizeMetadata(meta?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [key, val] of Object.entries(meta)) {
    if (count >= 20) break;
    count++;
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = "[REDACTED]";
      continue;
    }
    if (typeof val === "string") {
      out[key] = sanitizeErrorText(val, 512);
    } else if (typeof val === "number" || typeof val === "boolean" || val === null) {
      out[key] = val;
    } else if (val !== undefined) {
      try {
        out[key] = sanitizeErrorText(JSON.stringify(val), 512);
      } catch {
        out[key] = "[UNSERIALIZABLE]";
      }
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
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

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: unknown; message?: unknown };
  if (e.name === "AbortError") return true;
  if (typeof e.message === "string" && e.message.toLowerCase().includes("aborted")) return true;
  return false;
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
  recentTimestamps.push(now);
  return false;
}

function scheduleFlush(): void {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushErrorReports(false);
  }, config.flushIntervalMs);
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

    queue.push(event);
    if (queue.length >= config.maxBatchSize) {
      flushErrorReports(false);
    } else {
      scheduleFlush();
    }
  } catch {
    // Telemetry must never break application code
  }
  return eventId;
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

export function flushErrorReports(preferBeacon = false): void {
  try {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (queue.length === 0) return;

    const batch = queue.splice(0, config.maxBatchSize);
    const payload = JSON.stringify({ events: batch });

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
      void fetch(config.endpoint, {
        method: "POST",
        credentials: "include",
        keepalive: true,
        headers: {
          "Content-Type": "application/json",
        },
        body: payload,
      }).catch(() => {
        // Silent drop on network/backend unavailability
      });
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

  const handleVisibilityChange = () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      flushErrorReports(true);
    }
  };

  const handlePageHide = () => {
    flushErrorReports(true);
  };

  window.addEventListener("error", handleWindowError, true);
  window.addEventListener("unhandledrejection", handleUnhandledRejection);
  window.addEventListener("pagehide", handlePageHide);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }

  initialized = true;
  teardownListeners = () => {
    window.removeEventListener("error", handleWindowError, true);
    window.removeEventListener("unhandledrejection", handleUnhandledRejection);
    window.removeEventListener("pagehide", handlePageHide);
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
  queue = [];
  recentTimestamps = [];
  recentFingerprints.clear();
  currentContext = { role: "anonymous", route: "/", authenticated: false };
  config = {
    endpoint: DEFAULT_ENDPOINT,
    flushIntervalMs: DEFAULT_FLUSH_INTERVAL_MS,
    maxEventsPerMinute: DEFAULT_MAX_EVENTS_PER_MINUTE,
    maxBatchSize: DEFAULT_MAX_BATCH_SIZE,
    dedupWindowMs: DEFAULT_DEDUP_WINDOW_MS,
  };
}
