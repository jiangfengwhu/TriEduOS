import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  fetchCurrentUser,
  streamAgentRunEventsApi,
  uploadStorageFile,
} from "../src/client/lib/api";
import {
  __resetErrorReporterForTests,
  computeErrorFingerprint,
  flushErrorReports,
  initErrorReporter,
  isTelemetrySelfPath,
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
});
