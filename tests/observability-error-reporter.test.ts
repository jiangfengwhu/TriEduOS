import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../src/client/components/ui/ErrorBoundary";
import {
  ApiError,
  fetchCurrentUser,
  parseExamToAssignmentApi,
  setUnauthorizedHandler,
  streamAIChat,
  streamAgentRunEventsApi,
  uploadStorageFile,
} from "../src/client/lib/api";
import { exportClassStudentsCsv } from "../src/client/lib/class-lifecycle-api";
import {
  __resetErrorReporterForTests,
  computeErrorFingerprint,
  flushErrorReports,
  initErrorReporter,
  isErrorReportedByBoundary,
  isTelemetrySelfPath,
  markErrorReportedByBoundary,
  reportApiError,
  reportError,
  sanitizeErrorText,
  sanitizeUrl,
  setErrorReporterContext,
} from "../src/client/lib/errorReporter";

describe("Frontend errorReporter SDK & API observability loop", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    __resetErrorReporterForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    setUnauthorizedHandler(null);
    __resetErrorReporterForTests();
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("redacts Bearer tokens, JWTs, API keys, emails, CN phones, ID cards, and sensitive query params", () => {
    const raw =
      "Bearer secret_tok_999 email=parent@demo.cn phone=13812345678 id=11010519900101123X apiKey=sk-proj-1234567890abcdef jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c3JfMSJ9.sig123456";
    const cleaned = sanitizeErrorText(raw);

    for (const secret of [
      "secret_tok_999",
      "parent@demo.cn",
      "13812345678",
      "11010519900101123X",
      "sk-proj-1234567890abcdef",
      "eyJhbGciOiJIUzI1NiJ9",
    ]) {
      expect(cleaned).not.toContain(secret);
    }

    const cleanedUrl = sanitizeUrl(
      "/teacher/textbooks?token=my_secret&email=a@b.com&tab=library",
    );
    expect(cleanedUrl).not.toContain("my_secret");
    expect(cleanedUrl).not.toContain("a@b.com");
    expect(cleanedUrl).toContain("tab=library");
  });

  it("normalizes dynamic IDs when computing fingerprints", () => {
    const fp1 = computeErrorFingerprint(
      "TypeError",
      "Cannot read textbook 550e8400-e29b-41d4-a716-446655440000 row 98765",
      "TypeError\n  at TextbookPanel (app.js:42:10)",
    );
    const fp2 = computeErrorFingerprint(
      "TypeError",
      "Cannot read textbook 11111111-2222-3333-4444-555555555555 row 12345",
      "TypeError\n  at TextbookPanel (app.js:42:10)",
    );
    expect(fp1).toBe(fp2);
  });

  it("deduplicates identical bursts and enforces sliding-window rate limit", () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    initErrorReporter({
      flushIntervalMs: 1000,
      maxEventsPerMinute: 5,
      maxBatchSize: 20,
      dedupWindowMs: 10_000,
    });
    setErrorReporterContext({ role: "teacher", activeTab: "textbooks", locale: "zh-CN" });

    // 30 identical errors within 5 seconds -> deduplicated to 1
    for (let i = 0; i < 30; i++) {
      reportError({
        errorType: "TypeError",
        message: "Cannot read properties of undefined (reading 'regionNameZh')",
      });
    }
    flushErrorReports(false);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, firstInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const parsedFirst = JSON.parse(String(firstInit.body)) as {
      events: Array<{ errorType: string; message: string; metadata?: Record<string, unknown> }>;
    };
    expect(parsedFirst.events).toHaveLength(1);
    expect(parsedFirst.events[0]?.metadata?.role).toBe("teacher");
    expect(parsedFirst.events[0]?.metadata?.activeTab).toBe("textbooks");
    expect(firstInit.keepalive).toBe(true);

    // 10 distinct errors -> capped at remaining 4 in the 5/min sliding window
    for (let i = 0; i < 10; i++) {
      reportError({
        errorType: `DistinctErr_${i}`,
        message: `Unique failure variant alpha_${i}`,
      });
    }
    flushErrorReports(false);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, secondInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    const parsedSecond = JSON.parse(String(secondInit.body)) as { events: unknown[] };
    expect(parsedSecond.events).toHaveLength(4);
  });

  it("uses navigator.sendBeacon on pagehide flush when available and never throws on transport failure", () => {
    const beaconMock = vi.fn().mockReturnValue(true);
    const prevNav = globalThis.navigator;
    Object.defineProperty(globalThis, "navigator", {
      value: { sendBeacon: beaconMock },
      configurable: true,
    });

    try {
      reportError({ errorType: "RenderError", message: "beacon test" });
      flushErrorReports(true);
      expect(beaconMock).toHaveBeenCalledTimes(1);
      expect(beaconMock.mock.calls[0]?.[0]).toBe("/api/v1/telemetry/client-errors");
    } finally {
      Object.defineProperty(globalThis, "navigator", {
        value: prevNav,
        configurable: true,
      });
    }

    // Transport failure must be silently swallowed
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("offline")) as unknown as typeof fetch;
    expect(() => {
      reportError({ errorType: "OfflineError", message: "network down" });
      flushErrorReports(false);
    }).not.toThrow();
  });

  it("ignores AbortError and telemetry self-path to prevent infinite reporting loops", () => {
    expect(isTelemetrySelfPath("/api/v1/telemetry/client-errors")).toBe(true);

    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const abortErr = new Error("The operation was aborted");
    abortErr.name = "AbortError";

    expect(
      reportApiError({
        path: "/api/classes",
        method: "GET",
        message: "aborted",
        error: abortErr,
      }),
    ).toBeNull();

    expect(
      reportApiError({
        path: "/api/v1/telemetry/client-errors",
        method: "POST",
        status: 500,
        message: "telemetry down",
      }),
    ).toBeNull();

    flushErrorReports(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("extracts X-Request-ID and reports 5xx errors across requestJson, uploadStorageFile, and streamAgentRunEventsApi", async () => {
    const telemetryBodies: Array<{ events: Array<{ requestId?: string; httpStatus?: number; route?: string }> }> = [];

    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/telemetry/client-errors")) {
        telemetryBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(JSON.stringify({ accepted: 1, dropped: 0 }), { status: 202 });
      }
      return new Response(
        JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "Backend failed", requestId: "req-hdr-500" } }),
        {
          status: 500,
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": "req-hdr-500",
          },
        },
      );
    }) as unknown as typeof fetch;

    // 1. requestJson (fetchCurrentUser)
    try {
      await fetchCurrentUser();
      expect.unreachable("should throw ApiError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).requestId).toBe("req-hdr-500");
      expect((err as ApiError).status).toBe(500);
    }

    // 2. uploadStorageFile
    const file = new File(["hello"], "note.txt", { type: "text/plain" });
    try {
      await uploadStorageFile({ file, category: "homework", scopeId: "cls_1" });
      expect.unreachable("should throw ApiError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).requestId).toBe("req-hdr-500");
    }

    // 3. streamAgentRunEventsApi
    try {
      await streamAgentRunEventsApi("run_123", 0);
      expect.unreachable("should throw ApiError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).requestId).toBe("req-hdr-500");
    }

    flushErrorReports(false);
    expect(telemetryBodies.length).toBeGreaterThanOrEqual(1);
    const allEvents = telemetryBodies.flatMap((b) => b.events);
    expect(allEvents.length).toBeGreaterThanOrEqual(1);
    expect(allEvents[0]?.requestId).toBe("req-hdr-500");
    expect(allEvents[0]?.httpStatus).toBe(500);
  });

  it("prevents React 19 onCaughtError double-reporting for ErrorBoundary errors while preserving standalone fallback and primitive safety", () => {
    const sentBodies: Array<{ events: Array<{ eventId: string; errorType: string; message: string }> }> = [];
    globalThis.fetch = vi.fn().mockImplementation(async (_url: unknown, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(null, { status: 202 });
    }) as unknown as typeof fetch;

    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // 1. Simulate React 19 order: getDerivedStateFromError -> onCaughtError -> componentDidCatch
    const sharedErr = new Error("Render crash inside dashboard");
    const boundary = new ErrorBoundary({
      children: createElement("div", null, "content"),
    });
    const setStateSpy = vi.spyOn(boundary, "setState").mockImplementation(() => {});

    boundary.state = ErrorBoundary.getDerivedStateFromError(sharedErr);

    // React 19 onCaughtError runs before componentDidCatch
    if (!isErrorReportedByBoundary(sharedErr)) {
      reportError({
        error: sharedErr,
        errorType: "ReactCaughtError",
        message: sharedErr.message,
      });
    }

    boundary.componentDidCatch(sharedErr, { componentStack: "\n  at Dashboard" });
    expect(setStateSpy).toHaveBeenCalledTimes(1);

    // Even if onCaughtError runs after componentDidCatch, it must still be skipped
    if (!isErrorReportedByBoundary(sharedErr)) {
      reportError({
        error: sharedErr,
        errorType: "ReactCaughtError",
        message: sharedErr.message,
      });
    }

    // 2. Standalone error not caught by our ErrorBoundary still reports via onCaughtError fallback
    const standaloneErr = new Error("Third-party boundary error");
    expect(isErrorReportedByBoundary(standaloneErr)).toBe(false);
    if (!isErrorReportedByBoundary(standaloneErr)) {
      reportError({
        error: standaloneErr,
        errorType: "ReactCaughtError",
        message: standaloneErr.message,
      });
    }

    // 3. Non-object primitive thrown values must not throw in WeakSet helpers
    expect(() => markErrorReportedByBoundary("boom")).not.toThrow();
    expect(() => markErrorReportedByBoundary(null)).not.toThrow();
    expect(() => markErrorReportedByBoundary(42)).not.toThrow();
    expect(isErrorReportedByBoundary("boom")).toBe(false);
    expect(isErrorReportedByBoundary(null)).toBe(false);

    flushErrorReports(false);
    const events = sentBodies.flatMap((b) => b.events);
    expect(events).toHaveLength(2);
    expect(events[0]?.errorType).toBe("ReactErrorBoundary");
    expect(events[0]?.message).toContain("Render crash inside dashboard");
    expect(events[1]?.errorType).toBe("ReactCaughtError");
    expect(events[1]?.message).toContain("Third-party boundary error");

    consoleErrorSpy.mockRestore();
  });

  it("re-queues events on network/503/429 failures with exponential backoff up to maxRetryAttempts and does not retry 400", async () => {
    let callCount = 0;
    const fetchMock = vi.fn().mockImplementation(async () => {
      callCount += 1;
      if (callCount === 1) {
        throw new TypeError("offline");
      }
      if (callCount === 2) {
        return new Response(null, { status: 503 });
      }
      if (callCount === 3) {
        return new Response(null, { status: 429 });
      }
      return new Response(null, { status: 503 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    initErrorReporter({
      flushIntervalMs: 1000,
      retryBaseDelayMs: 2000,
      retryMaxDelayMs: 30_000,
      maxRetryAttempts: 3,
      maxQueueSize: 50,
    });

    reportError({ errorType: "OfflineBoom", message: "transient failure" });
    flushErrorReports(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Retry 1 after 2000ms
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Retry 2 after 4000ms
    await vi.advanceTimersByTimeAsync(3999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Retry 3 after 8000ms
    await vi.advanceTimersByTimeAsync(7999);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // Max retries (3) reached -> no further automatic retries
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // 4xx (other than 429) must NOT be re-queued or retried
    __resetErrorReporterForTests();
    const badRequestFetch = vi.fn().mockResolvedValue(new Response(null, { status: 400 }));
    globalThis.fetch = badRequestFetch as unknown as typeof fetch;

    initErrorReporter({
      retryBaseDelayMs: 1000,
      maxRetryAttempts: 3,
    });
    reportError({ errorType: "BadPayload", message: "client rejected" });
    flushErrorReports(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(badRequestFetch).toHaveBeenCalledTimes(1);
  });

  it("enforces bounded FIFO queue capacity and flushes queued events when window fires online", async () => {
    const listeners = new Map<string, Set<() => void>>();
    const fakeWindow = {
      location: { origin: "https://trieduos.local", pathname: "/teacher" },
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    };
    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true });

    let online = false;
    const deliveredMessages: string[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (!online) {
        throw new TypeError("NetworkError when attempting to fetch resource");
      }
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        events: Array<{ message: string }>;
      };
      for (const ev of parsed.events) {
        deliveredMessages.push(ev.message);
      }
      return new Response(null, { status: 202 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      const teardown = initErrorReporter({
        maxEventsPerMinute: 100,
        maxBatchSize: 20,
        maxQueueSize: 5,
        retryBaseDelayMs: 2000,
        maxRetryAttempts: 1,
        dedupWindowMs: 100,
      });

      // Report 8 distinct errors while offline; bounded queue (maxQueueSize=5) keeps only the 5 newest
      for (let i = 1; i <= 8; i++) {
        reportError({
          errorType: `QueueCapErr_${i}`,
          message: `offline_event_${i}`,
        });
      }
      flushErrorReports(false);
      // Exhaust the single retry while still offline
      await vi.advanceTimersByTimeAsync(3000);
      expect(deliveredMessages).toHaveLength(0);

      // Network recovers -> dispatch online event -> resets backoff and flushes the 5 newest events
      online = true;
      for (const fn of listeners.get("online") ?? []) {
        fn();
      }
      await Promise.resolve();
      await Promise.resolve();

      expect(deliveredMessages).toEqual([
        "offline_event_4",
        "offline_event_5",
        "offline_event_6",
        "offline_event_7",
        "offline_event_8",
      ]);

      teardown();
      expect(listeners.get("online")?.size ?? 0).toBe(0);
    } finally {
      Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
    }
  });

  it("reports ApiError 408 REQUEST_TIMEOUT in uploadStorageFile fetch fallback timeout branch", async () => {
    const telemetryBodies: Array<{
      events: Array<{ errorType: string; httpStatus?: number; route?: string; metadata?: Record<string, unknown> }>;
    }> = [];

    globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/telemetry/client-errors")) {
        telemetryBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return Promise.resolve(new Response(null, { status: 202 }));
      }
      // Hang until aborted by timeout controller
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const abortErr = new Error("The operation was aborted");
          abortErr.name = "AbortError";
          reject(abortErr);
        });
      });
    }) as unknown as typeof fetch;

    const file = new File(["hello"], "slow.pdf", { type: "application/pdf" });
    const uploadPromise = uploadStorageFile({
      file,
      category: "homework",
      scopeId: "cls_timeout",
      timeoutMs: 500,
    });
    // Attach rejection handler before advancing fake timers
    const caughtPromise = uploadPromise.catch((err: unknown) => err);

    await vi.advanceTimersByTimeAsync(600);
    const err = await caughtPromise;
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(408);
    expect((err as ApiError).code).toBe("REQUEST_TIMEOUT");

    flushErrorReports(false);
    const events = telemetryBodies.flatMap((b) => b.events);
    expect(events).toHaveLength(1);
    expect(events[0]?.httpStatus).toBe(408);
    expect(events[0]?.route).toContain("/storage/upload");
    expect(events[0]?.metadata?.code).toBe("REQUEST_TIMEOUT");
  });

  it("extracts X-Request-ID and reports 500 and network errors in exportClassStudentsCsv", async () => {
    const telemetryBodies: Array<{
      events: Array<{
        errorType: string;
        requestId?: string;
        httpStatus?: number;
        route?: string;
        metadata?: Record<string, unknown>;
      }>;
    }> = [];

    let mode: "server500" | "network" = "server500";
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/telemetry/client-errors")) {
        telemetryBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(null, { status: 202 });
      }
      if (mode === "network") {
        throw new TypeError("Failed to fetch CSV");
      }
      return new Response(
        JSON.stringify({ error: { code: "EXPORT_FAILED", message: "CSV generation failed" } }),
        {
          status: 500,
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": "req-csv-500",
          },
        },
      );
    }) as unknown as typeof fetch;

    // 1. Server 500 failure
    try {
      await exportClassStudentsCsv("cls_42");
      expect.unreachable("should throw ApiError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(500);
      expect((err as ApiError).requestId).toBe("req-csv-500");
    }

    // 2. Network failure
    mode = "network";
    await expect(exportClassStudentsCsv("cls_42")).rejects.toThrow("Failed to fetch CSV");

    flushErrorReports(false);
    const events = telemetryBodies.flatMap((b) => b.events);
    expect(events).toHaveLength(2);
    expect(events[0]?.errorType).toBe("ApiServerError");
    expect(events[0]?.requestId).toBe("req-csv-500");
    expect(events[0]?.httpStatus).toBe(500);
    expect(events[0]?.route).toContain("/classes/cls_42/students/export");
    expect(events[1]?.errorType).toBe("ApiNetworkError");
    expect(events[1]?.route).toContain("/classes/cls_42/students/export");
  });

  it("routes parseExamToAssignmentApi through requestFormData with ApiError, X-Request-ID, 401 handler, and 5xx/network telemetry", async () => {
    const telemetryBodies: Array<{
      events: Array<{
        errorType: string;
        requestId?: string;
        httpStatus?: number;
        route?: string;
      }>;
    }> = [];
    const seenCalls: Array<{ url: string; headers?: HeadersInit }> = [];
    let mode: "server500" | "unauth401" | "network" = "server500";

    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/telemetry/client-errors")) {
        telemetryBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(null, { status: 202 });
      }
      seenCalls.push({ url, headers: init?.headers });
      if (mode === "network") {
        throw new TypeError("Failed to upload exam");
      }
      if (mode === "unauth401") {
        return new Response(
          JSON.stringify({ error: { code: "SESSION_EXPIRED", message: "会话已过期" } }),
          {
            status: 401,
            headers: {
              "Content-Type": "application/json",
              "X-Request-ID": "req-exam-401",
            },
          },
        );
      }
      return new Response(
        JSON.stringify({ error: { code: "EXAM_PARSE_FAILED", message: "试卷解析服务异常" } }),
        {
          status: 502,
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": "req-exam-502",
          },
        },
      );
    }) as unknown as typeof fetch;

    const file = new File(["exam-bytes"], "midterm.pdf", { type: "application/pdf" });

    // 1. 5xx error with X-Request-ID and X-AI-BYOK header
    try {
      await parseExamToAssignmentApi({ file, apiKey: "sk-user-byok" });
      expect.unreachable("should throw ApiError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(502);
      expect((err as ApiError).code).toBe("EXAM_PARSE_FAILED");
      expect((err as ApiError).requestId).toBe("req-exam-502");
    }
    expect(seenCalls[0]?.url).toBe("/api/ai/assignments/parse-exam");
    expect((seenCalls[0]?.headers as Record<string, string>)?.["X-AI-BYOK"]).toBe("1");

    // 2. 401 triggers unauthorizedHandler
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);
    mode = "unauth401";
    try {
      await parseExamToAssignmentApi({ file });
      expect.unreachable("should throw ApiError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(401);
      expect((err as ApiError).requestId).toBe("req-exam-401");
    }
    expect(onUnauthorized).toHaveBeenCalledTimes(1);

    // 3. Network failure reports ApiNetworkError
    mode = "network";
    await expect(parseExamToAssignmentApi({ file })).rejects.toThrow("Failed to upload exam");

    flushErrorReports(false);
    const events = telemetryBodies.flatMap((b) => b.events);
    expect(events).toHaveLength(2);
    expect(events[0]?.errorType).toBe("ApiServerError");
    expect(events[0]?.httpStatus).toBe(502);
    expect(events[0]?.requestId).toBe("req-exam-502");
    expect(events[0]?.route).toContain("/ai/assignments/parse-exam");
    expect(events[1]?.errorType).toBe("ApiNetworkError");
    expect(events[1]?.route).toContain("/ai/assignments/parse-exam");
  });

  it("reports 5xx with X-Request-ID and preserves SSE_STREAM_ERROR code in streamSSEPost", async () => {
    const telemetryBodies: Array<{
      events: Array<{
        errorType: string;
        requestId?: string;
        httpStatus?: number;
        route?: string;
        metadata?: Record<string, unknown>;
      }>;
    }> = [];
    let mode: "server500" | "streamBreak" = "server500";

    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/telemetry/client-errors")) {
        telemetryBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(null, { status: 202 });
      }
      if (mode === "streamBreak") {
        const brokenStream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new Error("socket closed mid-stream"));
          },
        });
        return new Response(brokenStream, {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream",
            "X-Request-ID": "req-sse-break",
          },
        });
      }
      return new Response(
        JSON.stringify({ error: { code: "AI_UPSTREAM_503", message: "模型服务暂不可用" } }),
        {
          status: 503,
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": "req-sse-503",
          },
        },
      );
    }) as unknown as typeof fetch;

    try {
      await streamAIChat({ messages: [{ role: "user", content: "hi" }] });
      expect.unreachable("should throw ApiError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(503);
      expect((err as ApiError).code).toBe("AI_UPSTREAM_503");
      expect((err as ApiError).requestId).toBe("req-sse-503");
    }

    mode = "streamBreak";
    await expect(
      streamAIChat({ messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toThrow("socket closed mid-stream");

    flushErrorReports(false);
    const events = telemetryBodies.flatMap((b) => b.events);
    expect(events).toHaveLength(2);
    expect(events[0]?.httpStatus).toBe(503);
    expect(events[0]?.requestId).toBe("req-sse-503");
    expect(events[1]?.requestId).toBe("req-sse-break");
    expect(events[1]?.metadata?.code).toBe("SSE_STREAM_ERROR");
  });

  it("verifies React 19 dedup, PDF load/render error reporting, and Agent SSE disconnect reporting wiring", () => {
    const rootDir = path.resolve(__dirname, "..");
    const mainSrc = readFileSync(path.join(rootDir, "src/client/main.tsx"), "utf8");
    const pdfSrc = readFileSync(
      path.join(rootDir, "src/client/components/textbooks/PdfAnnotatorViewer.tsx"),
      "utf8",
    );
    const agentSrc = readFileSync(
      path.join(rootDir, "src/client/agent/GlobalAgentProvider.tsx"),
      "utf8",
    );

    expect(mainSrc).toContain("isErrorReportedByBoundary");
    expect(pdfSrc).toContain("PdfLoadError");
    expect(pdfSrc).toContain("PdfPageRenderError");
    expect(pdfSrc).toContain("onRenderError={handleRenderError}");
    expect(agentSrc).toContain("AgentStreamDisconnected");
  });
});
