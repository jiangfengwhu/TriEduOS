import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentCardErrorBoundary } from "../src/client/components/agent/AgentCardErrorBoundary";
import {
  AdminErrorDiagnosticsPanel,
  computeTimeRangeFromPreset,
  formatSanitizedMetadata,
  resolveTraceLookupQuery,
  summarizeErrorGroups,
} from "../src/client/components/teacher/AdminErrorDiagnosticsPanel";
import { InlineErrorAlert } from "../src/client/components/ui/InlineErrorAlert";
import { I18nProvider } from "../src/client/i18n/context";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import {
  ApiError,
  fetchObservabilityErrorEventsApi,
  fetchObservabilityErrorGroupDetailApi,
  fetchObservabilityErrorGroupsApi,
  updateObservabilityErrorGroupStatusApi,
  type ObservabilityErrorGroup,
} from "../src/client/lib/api";
import {
  __resetErrorReporterForTests,
  flushErrorReports,
  getUtf8ByteLength,
  initErrorReporter,
  MAX_TELEMETRY_BATCH_BYTES,
  reportError,
  sanitizeErrorText,
  sanitizeUrl,
  splitEventsIntoByteChunks,
} from "../src/client/lib/errorReporter";
import {
  extractErrorRequestId,
  getLocalizedErrorInfo,
  getLocalizedErrorMessage,
} from "../src/client/lib/errors";

describe("Wave 13: Frontend observability, byte-chunking, boundaries & admin diagnostics", () => {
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

  it("splits 10 x 6 KiB stack events into multiple <= 28 KiB UTF-8 batches without dropping events", () => {
    const sentPayloads: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (_url: unknown, init?: RequestInit) => {
      sentPayloads.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ accepted: 1, dropped: 0 }), { status: 202 });
    }) as unknown as typeof fetch;

    initErrorReporter({
      maxEventsPerMinute: 20,
      maxBatchSize: 20,
      maxBatchBytes: MAX_TELEMETRY_BATCH_BYTES,
      dedupWindowMs: 1000,
    });

    const largeStackPrefix = "Error: stack overflow\n" + "  at Frame (app.js:10:2)\n".repeat(230);
    expect(getUtf8ByteLength(largeStackPrefix)).toBeGreaterThan(5500);

    for (let i = 0; i < 10; i++) {
      reportError({
        errorType: `BigStackError_${i}`,
        message: `Large error payload #${i}`,
        stack: `${largeStackPrefix}  at UniqueFrame_${i} (chunk_${i}.js:${i}:1)`,
      });
    }

    flushErrorReports(false);

    expect(sentPayloads.length).toBeGreaterThanOrEqual(2);
    let totalEvents = 0;
    for (const payload of sentPayloads) {
      expect(getUtf8ByteLength(payload)).toBeLessThanOrEqual(MAX_TELEMETRY_BATCH_BYTES);
      const parsed = JSON.parse(payload) as { events: unknown[] };
      totalEvents += parsed.events.length;
    }
    expect(totalEvents).toBe(10);
  });

  it("clamps a single oversized (> 28 KiB) event to fit strictly within the 28 KiB byte limit", () => {
    const hugeEvent = {
      eventId: "evt_huge_1",
      errorType: "HugeError",
      message: "中文异常消息".repeat(400),
      stack: "at DeepComponent (bundle.js:1:1)\n".repeat(2000),
      componentStack: "in Card\n".repeat(1000),
      route: "/teacher/admin",
      releaseVersion: "v1.0.0",
    };

    const chunks = splitEventsIntoByteChunks([hugeEvent], MAX_TELEMETRY_BATCH_BYTES, 20);
    expect(chunks).toHaveLength(1);
    expect(getUtf8ByteLength(chunks[0]!)).toBeLessThanOrEqual(MAX_TELEMETRY_BATCH_BYTES);
  });

  it("redacts session_id, csrf, xsrf, and joinCode in error text, URLs, and metadata", () => {
    const raw =
      "session_id=sess_abc123 csrf=csrf_xyz789 xsrf=xsrf_token_42 joinCode=CLS-9988 join_code=ABC123";
    const cleaned = sanitizeErrorText(raw);
    for (const secret of ["sess_abc123", "csrf_xyz789", "xsrf_token_42", "CLS-9988", "ABC123"]) {
      expect(cleaned).not.toContain(secret);
    }

    const cleanedUrl = sanitizeUrl(
      "/teacher/classes?session_id=s_secret&csrf=c_secret&xsrf=x_secret&joinCode=JOIN999&tab=admin",
    );
    for (const secret of ["s_secret", "c_secret", "x_secret", "JOIN999"]) {
      expect(cleanedUrl).not.toContain(secret);
    }
    expect(cleanedUrl).toContain("tab=admin");
  });

  it("captures vite:preloadError, reports PreloadError, and enforces 60s anti-loop reload guard", () => {
    const listeners = new Map<string, Set<(ev: Event) => void>>();
    const storage = new Map<string, string>();
    const reloadSpy = vi.fn();
    const sentBodies: Array<{ events: Array<{ errorType: string; metadata?: Record<string, unknown> }> }> = [];

    globalThis.fetch = vi.fn().mockImplementation(async (_url: unknown, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(null, { status: 202 });
    }) as unknown as typeof fetch;

    const fakeWindow = {
      location: { origin: "https://trieduos.local", pathname: "/teacher", reload: reloadSpy },
      sessionStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, v);
        },
        removeItem: (k: string) => {
          storage.delete(k);
        },
      },
      addEventListener: (type: string, fn: (ev: Event) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: Event) => void) => {
        listeners.get(type)?.delete(fn);
      },
    };

    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true });

    try {
      const teardown = initErrorReporter({
        preloadReloadCooldownMs: 60_000,
        dedupWindowMs: 100,
        onPreloadReload: reloadSpy,
      });

      const dispatchPreload = (msg: string) => {
        const preventDefault = vi.fn();
        const ev = {
          type: "vite:preloadError",
          payload: new Error(msg),
          preventDefault,
        } as unknown as Event;
        for (const fn of listeners.get("vite:preloadError") ?? []) {
          fn(ev);
        }
        return preventDefault;
      };

      // First failure: should reload once and report reloadAttempted=true
      const prevent1 = dispatchPreload("Failed to fetch dynamically imported module chunk-a.js");
      expect(prevent1).toHaveBeenCalledTimes(1);
      expect(reloadSpy).toHaveBeenCalledTimes(1);

      // Second failure within 60s: must NOT reload (anti-loop protection)
      vi.advanceTimersByTime(5_000);
      const prevent2 = dispatchPreload("Failed to fetch dynamically imported module chunk-b.js");
      expect(prevent2).toHaveBeenCalledTimes(1);
      expect(reloadSpy).toHaveBeenCalledTimes(1);

      // Third failure after 61s cooldown: reload allowed again
      vi.advanceTimersByTime(61_000);
      dispatchPreload("Failed to fetch dynamically imported module chunk-c.js");
      expect(reloadSpy).toHaveBeenCalledTimes(2);

      const allEvents = sentBodies.flatMap((b) => b.events);
      expect(allEvents.length).toBeGreaterThanOrEqual(3);
      expect(allEvents[0]?.errorType).toBe("PreloadError");
      expect(allEvents[0]?.metadata?.reloadAttempted).toBe(true);
      expect(allEvents[1]?.metadata?.reloadBlocked).toBe(true);

      teardown();
    } finally {
      Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
    }
  });

  it("reports AgentCardRenderError with cardType metadata in AgentCardErrorBoundary and renders fallback", () => {
    const sentBodies: Array<{ events: Array<{ errorType: string; metadata?: Record<string, unknown> }> }> = [];
    globalThis.fetch = vi.fn().mockImplementation(async (_url: unknown, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(null, { status: 202 });
    }) as unknown as typeof fetch;

    const onError = vi.fn();
    const fallback = createElement("div", null, "Generic Fallback");
    const boundary = new AgentCardErrorBoundary({
      fallback,
      cardType: "timetable_conflict_preview",
      cardId: "card_123",
      cardTitle: "Timetable Preview",
      onError,
      children: createElement("div", null, "Specialized"),
    });

    const boom = new Error("Malformed timetable payload");
    boundary.state = AgentCardErrorBoundary.getDerivedStateFromError();
    boundary.componentDidCatch(boom, { componentStack: "\n  at TimetableConflictPreviewCard" });

    expect(boundary.render()).toBe(fallback);
    expect(onError).toHaveBeenCalledTimes(1);

    flushErrorReports(false);
    const events = sentBodies.flatMap((b) => b.events);
    expect(events).toHaveLength(1);
    expect(events[0]?.errorType).toBe("AgentCardRenderError");
    expect(events[0]?.metadata?.cardType).toBe("timetable_conflict_preview");
    expect(events[0]?.metadata?.cardId).toBe("card_123");
  });

  it("preserves requestId via getLocalizedErrorInfo while keeping getLocalizedErrorMessage compatible", () => {
    const apiErr = new ApiError(
      500,
      "Internal Server Error",
      "INTERNAL_ERROR",
      { requestId: "req_from_details" },
      "req_from_header",
    );

    expect(getLocalizedErrorMessage(apiErr, zhCN)).toBe(zhCN.errors.INTERNAL_ERROR);
    expect(extractErrorRequestId(apiErr)).toBe("req_from_header");

    const info = getLocalizedErrorInfo(apiErr, zhCN);
    expect(info.message).toBe(zhCN.errors.INTERNAL_ERROR);
    expect(info.requestId).toBe("req_from_header");
    expect(info.status).toBe(500);
    expect(info.code).toBe("INTERNAL_ERROR");

    const detailsOnlyErr = new ApiError(503, "Unavailable", undefined, {
      requestId: "req_detail_only",
    });
    expect(extractErrorRequestId(detailsOnlyErr)).toBe("req_detail_only");
  });

  it("renders requestId and copy diagnostics button in InlineErrorAlert when requestId is provided", () => {
    const withReqId = renderToStaticMarkup(
      createElement(InlineErrorAlert, {
        message: "服务暂时不可用，请稍后重试。",
        requestId: "req_trace_500_xyz",
        errorCode: "INTERNAL_ERROR",
      }),
    );
    expect(withReqId).toContain("req_trace_500_xyz");
    expect(withReqId).toContain('data-testid="inline-error-request-id"');
    expect(withReqId).toContain('data-testid="inline-error-copy-diagnostics"');

    const withoutReqId = renderToStaticMarkup(
      createElement(InlineErrorAlert, {
        message: "表单校验失败",
      }),
    );
    expect(withoutReqId).not.toContain('data-testid="inline-error-request-id"');
    expect(withoutReqId).not.toContain('data-testid="inline-error-copy-diagnostics"');
  });

  it("calls backend admin observability endpoints with properly encoded query parameters", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      if (String(input).includes("/groups/grp_1")) {
        return new Response(
          JSON.stringify({
            group: { id: "grp_1", errorType: "TypeError", affectedRoles: ["teacher"], occurrenceCount: 3 },
            events: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (String(input).includes("/events")) {
        return new Response(
          JSON.stringify({ events: [], total: 0, limit: 20, offset: 0 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ groups: [], total: 0, limit: 20, offset: 0 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await fetchObservabilityErrorGroupsApi({
      source: "frontend",
      role: "teacher",
      releaseVersion: "v1.2.0",
      route: "/teacher",
      sortBy: "count",
      limit: 20,
      offset: 0,
    });
    await fetchObservabilityErrorGroupDetailApi("grp_1", 15);
    await fetchObservabilityErrorEventsApi({ requestId: "req_abc_123", limit: 10 });

    expect(requestedUrls[0]).toContain("/v1/observability/errors/groups?");
    expect(requestedUrls[0]).toContain("source=frontend");
    expect(requestedUrls[0]).toContain("role=teacher");
    expect(requestedUrls[0]).toContain("releaseVersion=v1.2.0");
    expect(requestedUrls[0]).toContain("sortBy=count");

    expect(requestedUrls[1]).toContain("/v1/observability/errors/groups/grp_1?limit=15");
    expect(requestedUrls[2]).toContain("/v1/observability/errors/events?");
    expect(requestedUrls[2]).toContain("requestId=req_abc_123");
  });

  it("enforces admin-only gate in AdminErrorDiagnosticsPanel and computes summaries accurately", () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // Non-admin must render empty and trigger zero network calls
    const nonAdminHtml = renderToStaticMarkup(
      createElement(I18nProvider, null, createElement(AdminErrorDiagnosticsPanel, { isAdmin: false })),
    );
    expect(nonAdminHtml).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();

    // Admin renders diagnostics panel with semantic teacher/admin deep-blue token & requestId lookup
    const adminHtml = renderToStaticMarkup(
      createElement(I18nProvider, null, createElement(AdminErrorDiagnosticsPanel, { isAdmin: true })),
    );
    expect(adminHtml).toContain('data-testid="admin-error-diagnostics-panel"');
    expect(adminHtml).toContain('data-testid="diagnostics-request-id-input"');
    expect(adminHtml).toContain("var(--role-primary)");

    // Time range & summary helpers
    const fixedNow = Date.parse("2026-06-01T12:00:00.000Z");
    expect(computeTimeRangeFromPreset("1h", fixedNow)).toBe("2026-06-01T11:00:00.000Z");
    expect(computeTimeRangeFromPreset("24h", fixedNow)).toBe("2026-05-31T12:00:00.000Z");
    expect(computeTimeRangeFromPreset("all", fixedNow)).toBeUndefined();

    const sampleGroups: ObservabilityErrorGroup[] = [
      {
        id: "g1",
        fingerprint: "fp1",
        source: "frontend",
        errorType: "AgentCardRenderError",
        normalizedMessage: "boom",
        sampleMessage: "boom",
        route: "/teacher",
        releaseVersion: "v1.2.0",
        affectedRoles: ["teacher"],
        occurrenceCount: 12,
        firstSeenAt: "2026-06-01T08:00:00Z",
        lastSeenAt: "2026-06-01T11:30:00Z",
      },
      {
        id: "g2",
        fingerprint: "fp2",
        source: "backend",
        errorType: "INTERNAL_ERROR",
        normalizedMessage: "db timeout",
        sampleMessage: "db timeout",
        route: "/api/v1/classes",
        releaseVersion: "v1.2.1",
        affectedRoles: ["admin", "teacher"],
        occurrenceCount: 5,
        firstSeenAt: "2026-06-01T09:00:00Z",
        lastSeenAt: "2026-06-01T11:50:00Z",
      },
    ];
    const summary = summarizeErrorGroups(sampleGroups, 2);
    expect(summary).toEqual({
      totalGroups: 2,
      totalOccurrences: 17,
      frontendGroups: 1,
      backendGroups: 1,
      latestRelease: "v1.2.1",
    });
  });

  it("verifies React 19 root hooks and tiered ErrorBoundary wiring across main.tsx, App.tsx, AppShell.tsx, and AgentResultCardView.tsx", () => {
    const rootDir = path.resolve(__dirname, "..");
    const mainSrc = readFileSync(path.join(rootDir, "src/client/main.tsx"), "utf8");
    const appSrc = readFileSync(path.join(rootDir, "src/client/App.tsx"), "utf8");
    const shellSrc = readFileSync(path.join(rootDir, "src/client/components/AppShell.tsx"), "utf8");
    const cardViewSrc = readFileSync(
      path.join(rootDir, "src/client/components/agent/AgentResultCardView.tsx"),
      "utf8",
    );

    expect(mainSrc).toContain("onUncaughtError");
    expect(mainSrc).toContain("onCaughtError");
    expect(mainSrc).toContain("onRecoverableError");

    expect(cardViewSrc).toContain("cardType={registered.key}");

    // Verify all 3 lazy modals in App.tsx have independent ErrorBoundary wrappers
    expect(appSrc).toMatch(/<ErrorBoundary[\s\S]*?<LazyAIProviderModal/);
    expect(appSrc).toMatch(/<ErrorBoundary[\s\S]*?<LazyChangePasswordModal/);
    expect(appSrc).toMatch(/<ErrorBoundary[\s\S]*?<LazyReAuthModal/);

    // Verify AppShell no longer mounts detached LazyGlobalAgentDrawer
    expect(shellSrc).not.toContain("<LazyGlobalAgentDrawer");
  });

  it("supports scope, status, eventId, detail offset, and PATCH triage status API calls", async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method, body: init?.body ? String(init.body) : undefined });
      if (init?.method === "PATCH") {
        return new Response(
          JSON.stringify({ group: { id: "grp_1", status: "resolved", resolvedInRelease: "abc123456789" } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/groups/grp_1")) {
        return new Response(
          JSON.stringify({
            group: { id: "grp_1", errorType: "TypeError", affectedRoles: ["teacher"], occurrenceCount: 3, status: "open" },
            events: [],
            eventsTotal: 45,
            eventsLimit: 20,
            eventsOffset: 20,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/events")) {
        return new Response(
          JSON.stringify({ events: [], total: 0, limit: 20, offset: 20 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          groups: [],
          total: 25,
          limit: 20,
          offset: 0,
          summary: {
            totalGroups: 25,
            totalOccurrences: 120,
            frontendGroups: 15,
            backendGroups: 10,
            latestRelease: "abc123456789",
          },
          canAccessSystemScope: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const groupsRes = await fetchObservabilityErrorGroupsApi({
      scope: "all",
      status: "open",
      releaseVersion: "abc123456789",
    });
    expect(groupsRes.canAccessSystemScope).toBe(true);
    expect(groupsRes.summary?.totalOccurrences).toBe(120);

    await fetchObservabilityErrorGroupDetailApi("grp_1", 20, undefined, 20);
    await fetchObservabilityErrorEventsApi({ scope: "system", eventId: "evt_login_001", offset: 20 });
    const patchRes = await updateObservabilityErrorGroupStatusApi("grp_1", {
      status: "resolved",
      resolvedInRelease: "abc123456789",
    });

    expect(calls[0]?.url).toContain("scope=all");
    expect(calls[0]?.url).toContain("status=open");
    expect(calls[1]?.url).toContain("/v1/observability/errors/groups/grp_1?limit=20&offset=20");
    expect(calls[2]?.url).toContain("scope=system");
    expect(calls[2]?.url).toContain("eventId=evt_login_001");
    expect(calls[2]?.url).toContain("offset=20");
    expect(calls[3]?.method).toBe("PATCH");
    expect(calls[3]?.body).toContain('"status":"resolved"');
    expect(patchRes.group.status).toBe("resolved");
  });

  it("auto-detects evt_ vs req_ trace IDs, redacts metadata safely, and renders scope/status controls", () => {
    expect(resolveTraceLookupQuery("evt_abc123", "auto")).toEqual({
      eventId: "evt_abc123",
      kind: "eventId",
    });
    expect(resolveTraceLookupQuery("req_xyz789", "auto")).toEqual({
      requestId: "req_xyz789",
      kind: "requestId",
    });
    expect(resolveTraceLookupQuery("custom_id", "eventId")).toEqual({
      eventId: "custom_id",
      kind: "eventId",
    });

    const formatted = formatSanitizedMetadata({
      componentStack: "  at LoginForm (app.js:12) token=secret_abc123",
      activeTab: "classes",
      method: "POST",
      durationMs: 412,
      apiKey: "sk-should-be-redacted",
      retryCount: 2,
    });
    expect(formatted).not.toBeNull();
    expect(formatted?.activeTab).toBe("classes");
    expect(formatted?.method).toBe("POST");
    expect(formatted?.durationMs).toBe("412");
    expect(formatted?.componentStack).toContain("LoginForm");
    expect(formatted?.componentStack).not.toContain("secret_abc123");
    expect(formatted?.extras.find((x) => x.key === "apiKey")?.value).toBe("[REDACTED]");
    expect(formatted?.extras.find((x) => x.key === "retryCount")?.value).toBe("2");

    const html = renderToStaticMarkup(
      createElement(I18nProvider, null, createElement(AdminErrorDiagnosticsPanel, { isAdmin: true })),
    );
    expect(html).toContain('data-testid="diagnostics-scope-select"');
    expect(html).toContain('data-testid="diagnostics-status-select"');
    expect(html).toContain('data-testid="diagnostics-trace-mode-select"');
    expect(html).toContain('data-testid="diagnostics-kpi-total-occurrences"');
    expect(html).toContain("系统与认证前异常");
    expect(html).toContain("活跃未处理 (open)");
  });
});
