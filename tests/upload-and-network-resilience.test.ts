import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSanitizedDiagnosticSummary } from "../src/client/components/ui/ErrorBoundary";
import {
  FileUploadDropzone,
  formatUploadValidationError,
} from "../src/client/components/ui/FileUploadDropzone";
import { getInitialOnlineStatus } from "../src/client/hooks/useNetworkStatus";
import { I18nProvider } from "../src/client/i18n/context";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import {
  API_BASE,
  ApiError,
  parseErrorPayload,
  requestJson,
  setUnauthorizedHandler,
  uploadStorageFile,
} from "../src/client/lib/api";
import {
  DEFAULT_MAX_UPLOAD_BYTES,
  STORAGE_CATEGORIES,
  TEXTBOOK_MAX_UPLOAD_BYTES,
  UPLOAD_RULES,
  formatAllowedExtensionsLabel,
  formatUploadSize,
  getUploadRule,
  validateUploadFile,
} from "../src/shared/upload-rules";

interface MockXHRInstance {
  method: string;
  url: string;
  withCredentials: boolean;
  timeout: number;
  status: number;
  responseText: string;
  headers: Record<string, string>;
  aborted: boolean;
  upload: {
    onprogress:
      | ((event: { lengthComputable: boolean; loaded: number; total: number }) => void)
      | null;
  };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  ontimeout: (() => void) | null;
  open: (method: string, url: string) => void;
  getResponseHeader: (name: string) => string | null;
  abort: () => void;
  send: (body: FormData) => void;
}

describe("shared/upload-rules contract alignment", () => {
  it("defines all 8 storage categories with backend-aligned size limits and zero unsupported spreadsheet/data formats", () => {
    expect(STORAGE_CATEGORIES).toHaveLength(8);
    expect(DEFAULT_MAX_UPLOAD_BYTES).toBe(10 * 1024 * 1024);
    expect(TEXTBOOK_MAX_UPLOAD_BYTES).toBe(25 * 1024 * 1024);

    for (const category of STORAGE_CATEGORIES) {
      const rule = UPLOAD_RULES[category];
      expect(rule.category).toBe(category);
      expect(rule.extensions.length).toBeGreaterThan(0);
      expect(rule.mimeTypes.length).toBeGreaterThan(0);
      expect(rule.accept).not.toContain(".csv");
      expect(rule.accept).not.toContain(".json");
      expect(rule.accept).not.toContain(".xls");
      expect(rule.accept).not.toContain(".xlsx");
      expect(rule.accept).not.toContain(".svg");
      expect(rule.accept).not.toContain(".html");

      if (category === "textbook-docs") {
        expect(rule.maxBytes).toBe(TEXTBOOK_MAX_UPLOAD_BYTES);
      } else {
        expect(rule.maxBytes).toBe(DEFAULT_MAX_UPLOAD_BYTES);
      }
    }
  });

  it("rejects empty files, oversized files, and unsupported extensions like .csv/.json/.xlsx/.svg", () => {
    expect(
      validateUploadFile({ name: "empty.pdf", type: "application/pdf", size: 0 }, "homework"),
    ).toMatchObject({
      valid: false,
      reason: "empty_file",
    });

    const tooBigHomework = validateUploadFile(
      { name: "essay.pdf", type: "application/pdf", size: DEFAULT_MAX_UPLOAD_BYTES + 1 },
      "homework",
    );
    expect(tooBigHomework.valid).toBe(false);
    expect(tooBigHomework.reason).toBe("file_too_large");
    expect(tooBigHomework.maxBytes).toBe(DEFAULT_MAX_UPLOAD_BYTES);

    // 18 MB is allowed for textbook-docs (25 MB limit) but rejected for homework (10 MB limit)
    const mediumTextbook = validateUploadFile(
      { name: "math-grade9.pdf", type: "application/pdf", size: 18 * 1024 * 1024 },
      "textbook-docs",
    );
    expect(mediumTextbook.valid).toBe(true);

    const tooBigTextbook = validateUploadFile(
      { name: "huge.pdf", type: "application/pdf", size: TEXTBOOK_MAX_UPLOAD_BYTES + 1 },
      "textbook-docs",
    );
    expect(tooBigTextbook.valid).toBe(false);
    expect(tooBigTextbook.reason).toBe("file_too_large");

    for (const badName of [
      "grades.csv",
      "config.json",
      "sheet.xlsx",
      "old.xls",
      "vector.svg",
      "page.html",
    ]) {
      expect(
        validateUploadFile(
          { name: badName, type: "application/octet-stream", size: 1024 },
          "lesson-materials",
        ),
      ).toMatchObject({
        valid: false,
        reason: "unsupported_type",
      });
    }
  });

  it("accepts valid files including application/octet-stream fallback when extension matches", () => {
    expect(
      validateUploadFile(
        { name: "notes.md", type: "application/octet-stream", size: 2048 },
        "lesson-materials",
      ),
    ).toEqual({ valid: true });

    expect(
      validateUploadFile(
        { name: "photo.webp", type: "image/webp", size: 512_000 },
        "mistake-photos",
      ),
    ).toEqual({ valid: true });

    expect(
      validateUploadFile(
        { name: "notice.pdf", type: "application/pdf", size: 1024 },
        "mistake-photos",
      ),
    ).toMatchObject({ valid: false, reason: "unsupported_type" });

    expect(formatUploadSize(10 * 1024 * 1024)).toBe("10 MB");
    expect(formatUploadSize(1536 * 1024)).toBe("1.5 MB");
    expect(formatAllowedExtensionsLabel("mistake-photos")).toBe("PNG / JPG / WEBP");
    expect(getUploadRule("textbook-docs").maxBytes).toBe(25 * 1024 * 1024);
  });
});

describe("client/lib/api requestJson timeout & idempotent GET retry", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setUnauthorizedHandler(null);
    vi.restoreAllMocks();
  });

  it("retries GET on transient 503 and network errors and succeeds on subsequent attempt", async () => {
    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError("Failed to fetch");
      }
      if (calls === 2) {
        return new Response(
          JSON.stringify({ error: "Service unavailable", code: "SERVICE_UNAVAILABLE" }),
          {
            status: 503,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      return new Response(JSON.stringify({ ok: true, attempt: calls }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const data = await requestJson<{ ok: boolean; attempt: number }>("/api/test-retry", {
      method: "GET",
      retryBaseDelayMs: 1,
    });

    expect(calls).toBe(3);
    expect(data).toEqual({ ok: true, attempt: 3 });
  });

  it("never retries POST/PUT/PATCH/DELETE on transient network errors or 502", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      const fetchMock = vi.fn(async () => {
        return new Response(JSON.stringify({ error: "Bad Gateway" }), {
          status: 502,
          headers: { "Content-Type": "application/json" },
        });
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        requestJson("/api/mutate", {
          method,
          body: JSON.stringify({ a: 1 }),
          retryBaseDelayMs: 1,
        }),
      ).rejects.toMatchObject({ status: 502 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it("never retries GET on 4xx or 500 errors", async () => {
    for (const status of [400, 401, 403, 404, 413, 500]) {
      const fetchMock = vi.fn(async () => {
        return new Response(JSON.stringify({ error: `HTTP ${status}` }), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        requestJson(`/api/status-${status}`, {
          method: "GET",
          retryBaseDelayMs: 1,
        }),
      ).rejects.toMatchObject({ status });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it("aborts slow requests and throws ApiError(408, ..., REQUEST_TIMEOUT)", async () => {
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    }) as typeof fetch;

    await expect(
      requestJson("/api/slow", {
        method: "GET",
        timeoutMs: 25,
        retryBaseDelayMs: 1,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return err instanceof ApiError && err.status === 408 && err.code === "REQUEST_TIMEOUT";
    });
  });

  it("exports unified API_BASE and parseErrorPayload for domain API modules", () => {
    expect(API_BASE).toBe("/api");

    expect(
      parseErrorPayload(
        JSON.stringify({ error: { code: "FORBIDDEN", message: "无权限", requestId: "req_1" } }),
        "fallback",
      ),
    ).toEqual({
      message: "无权限",
      code: "FORBIDDEN",
      details: { code: "FORBIDDEN", message: "无权限", requestId: "req_1" },
    });

    expect(
      parseErrorPayload(
        JSON.stringify({ error: "Bad request", code: "INVALID_INPUT" }),
        "fallback",
      ),
    ).toEqual({
      message: "Bad request",
      code: "INVALID_INPUT",
      details: undefined,
    });

    expect(
      parseErrorPayload(
        JSON.stringify({ message: "Export failed", code: "EXPORT_ERROR" }),
        "fallback",
      ),
    ).toEqual({
      message: "Export failed",
      code: "EXPORT_ERROR",
      details: undefined,
    });

    expect(parseErrorPayload("plain text error", "fallback")).toEqual({
      message: "plain text error",
      code: undefined,
      details: undefined,
    });

    expect(parseErrorPayload("", "Export failed (500)")).toEqual({
      message: "Export failed (500)",
      code: undefined,
      details: undefined,
    });
  });
});

describe("client/lib/api uploadStorageFile via XMLHttpRequest", () => {
  const originalXHR = globalThis.XMLHttpRequest;

  afterEach(() => {
    if (originalXHR === undefined) {
      Reflect.deleteProperty(globalThis, "XMLHttpRequest");
    } else {
      globalThis.XMLHttpRequest = originalXHR;
    }
    setUnauthorizedHandler(null);
    vi.restoreAllMocks();
  });

  function installMockXHR(
    handler: (instance: MockXHRInstance) => void,
  ): { instances: MockXHRInstance[] } {
    const instances: MockXHRInstance[] = [];

    class MockXHR implements MockXHRInstance {
      method = "";
      url = "";
      withCredentials = false;
      timeout = 0;
      status = 0;
      responseText = "";
      headers: Record<string, string> = {};
      aborted = false;
      upload = {
        onprogress: null as
          | ((event: { lengthComputable: boolean; loaded: number; total: number }) => void)
          | null,
      };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      ontimeout: (() => void) | null = null;

      open(method: string, url: string) {
        this.method = method;
        this.url = url;
      }

      getResponseHeader(name: string): string | null {
        return this.headers[name.toLowerCase()] ?? null;
      }

      abort() {
        this.aborted = true;
        this.onabort?.();
      }

      send(_body: FormData) {
        instances.push(this);
        queueMicrotask(() => handler(this));
      }
    }

    globalThis.XMLHttpRequest = MockXHR as unknown as typeof XMLHttpRequest;
    return { instances };
  }

  it("reports upload progress, sets withCredentials=true, and resolves uploaded object", async () => {
    const progressValues: number[] = [];
    const { instances } = installMockXHR((xhr) => {
      xhr.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
      xhr.status = 200;
      xhr.responseText = JSON.stringify({
        object: {
          key: "homework/hw-1/test.pdf",
          fileName: "test.pdf",
          contentType: "application/pdf",
          size: 100,
          downloadUrl: "/api/storage/object?key=homework/hw-1/test.pdf",
        },
      });
      xhr.onload?.();
    });

    const file = new File(["hello"], "test.pdf", { type: "application/pdf" });
    const result = await uploadStorageFile({
      category: "homework",
      scopeId: "hw-1",
      file,
      onProgress: (p) => progressValues.push(p),
    });

    expect(instances).toHaveLength(1);
    expect(instances[0].withCredentials).toBe(true);
    expect(instances[0].method).toBe("POST");
    expect(progressValues).toEqual([50, 100]);
    expect(result.object.key).toBe("homework/hw-1/test.pdf");
  });

  it("cancels in-flight XHR when AbortSignal aborts", async () => {
    const controller = new AbortController();
    const { instances } = installMockXHR(() => {
      controller.abort();
    });

    const file = new File(["hello"], "test.pdf", { type: "application/pdf" });
    await expect(
      uploadStorageFile({
        category: "homework",
        scopeId: "hw-1",
        file,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(instances[0].aborted).toBe(true);
  });

  it("maps XHR timeout to ApiError(408, ..., REQUEST_TIMEOUT) and 413 to FILE_TOO_LARGE", async () => {
    installMockXHR((xhr) => {
      xhr.ontimeout?.();
    });

    const file = new File(["hello"], "test.pdf", { type: "application/pdf" });
    await expect(
      uploadStorageFile({
        category: "homework",
        scopeId: "hw-1",
        file,
        timeoutMs: 1000,
      }),
    ).rejects.toMatchObject({
      status: 408,
      code: "REQUEST_TIMEOUT",
    });

    installMockXHR((xhr) => {
      xhr.status = 413;
      xhr.headers["x-request-id"] = "req-413-test";
      xhr.responseText = JSON.stringify({
        error: "File exceeds max size",
        code: "FILE_TOO_LARGE",
      });
      xhr.onload?.();
    });

    await expect(
      uploadStorageFile({
        category: "homework",
        scopeId: "hw-1",
        file,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ApiError &&
        err.status === 413 &&
        err.code === "FILE_TOO_LARGE" &&
        err.requestId === "req-413-test"
      );
    });
  });

  it("invokes unauthorizedHandler on HTTP 401 upload response", async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);

    installMockXHR((xhr) => {
      xhr.status = 401;
      xhr.responseText = JSON.stringify({ error: "Unauthorized", code: "UNAUTHORIZED" });
      xhr.onload?.();
    });

    const file = new File(["hello"], "test.pdf", { type: "application/pdf" });
    await expect(
      uploadStorageFile({
        category: "homework",
        scopeId: "hw-1",
        file,
      }),
    ).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});

describe("FileUploadDropzone & validation formatting", () => {
  it("renders accessible dropzone markup with backend-aligned accept attribute", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(FileUploadDropzone, {
          category: "homework",
          scopeId: "hw-1",
          onUploaded: () => {},
          testId: "hw-upload",
        }),
      ),
    );

    expect(html).toContain('role="button"');
    expect(html).toContain('data-testid="hw-upload"');
    expect(html).toContain('type="file"');
    expect(html).not.toContain(".csv");
    expect(html).not.toContain(".json");
    expect(html).not.toContain(".xlsx");
  });

  it("formats localized validation errors for zh-CN and en", () => {
    expect(
      formatUploadValidationError({ valid: false, reason: "empty_file" }, "homework", zhCN),
    ).toBe(zhCN.upload.emptyFileError);
    expect(
      formatUploadValidationError({ valid: false, reason: "empty_file" }, "homework", en),
    ).toBe(en.upload.emptyFileError);

    const tooLargeZh = formatUploadValidationError(
      {
        valid: false,
        reason: "file_too_large",
        maxBytes: 10 * 1024 * 1024,
        actualBytes: 12 * 1024 * 1024,
      },
      "homework",
      zhCN,
    );
    expect(tooLargeZh).toContain("10 MB");
    expect(tooLargeZh).toContain("12 MB");

    const unsupportedEn = formatUploadValidationError(
      { valid: false, reason: "unsupported_type" },
      "mistake-photos",
      en,
    );
    expect(unsupportedEn).toContain("PNG / JPG / WEBP");
  });
});

describe("useNetworkStatus & ErrorBoundary diagnostic sanitization", () => {
  it("defaults initial online status to true in non-browser environments", () => {
    expect(getInitialOnlineStatus()).toBe(true);
  });

  it("builds a sanitized diagnostic summary redacting tokens, cookies, emails, and truncating long stacks", () => {
    const longStack = `at Component (app.js:1:1)\n${"x".repeat(1200)}`;
    const summary = buildSanitizedDiagnosticSummary({
      errorName: "TypeError",
      errorMessage:
        "Failed for user alice@school.edu phone 13812345678 Authorization: Bearer secret.jwt.token Cookie=sid=abc123",
      stack: longStack,
      route: "https://edu.example.com/student?token=secret123&tab=homework",
      occurredAt: "2026-12-25T12:00:00.000Z",
      eventId: "evt_12345",
      requestId: "req_67890",
    });

    expect(summary).toContain("TriEduOS Diagnostic Summary");
    expect(summary).toContain("Time: 2026-12-25T12:00:00.000Z");
    expect(summary).toContain("EventId: evt_12345");
    expect(summary).toContain("RequestId: req_67890");
    expect(summary).not.toContain("alice@school.edu");
    expect(summary).not.toContain("13812345678");
    expect(summary).not.toContain("secret.jwt.token");
    expect(summary).not.toContain("sid=abc123");
    expect(summary).not.toContain("token=secret123");
    expect(summary).toContain("[truncated]");
  });
});
