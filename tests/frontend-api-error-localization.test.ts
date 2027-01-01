import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Linter, type ESLint } from "eslint";
import tseslint from "typescript-eslint";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getCurrentDictionary,
  getCurrentLocale,
  setActiveI18nState,
} from "../src/client/i18n/context";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { createAbortError, isAbortError } from "../src/client/lib/abort";
import {
  ApiError,
  requestBlob,
  requestFormData,
  requestJson,
  streamAIChat,
} from "../src/client/lib/api";
import { resolveLocalizedApiErrorMessage } from "../src/client/lib/error-localization";
import {
  __resetErrorReporterForTests,
  flushErrorReports,
  type ClientErrorEvent,
} from "../src/client/lib/errorReporter";
import {
  getLocalizedErrorInfo,
  getLocalizedErrorMessage,
} from "../src/client/lib/errors";
import {
  OfflineQueuedError,
  offlineWriteQueue,
} from "../src/client/lib/offline-queue";

const ROOT = resolve(process.cwd());

describe("统一 API 边界层错误自动本地化与静态防回归门禁", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    setActiveI18nState("zh-CN");
    __resetErrorReporterForTests();
    await offlineWriteQueue.setScope(null);
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    setActiveI18nState("zh-CN");
    __resetErrorReporterForTests();
    await offlineWriteQueue.setScope(null);
    vi.restoreAllMocks();
  });

  describe("1. 同步词典读取与纯函数解析器", () => {
    it("默认返回 zh-CN 词典；英文词典未加载时安全回退 zhCN，加载后实时切换 en", () => {
      expect(getCurrentLocale()).toBe("zh-CN");
      expect(getCurrentDictionary()).toBe(zhCN);

      setActiveI18nState("en", null);
      expect(getCurrentLocale()).toBe("en");
      expect(getCurrentDictionary()).toBe(zhCN);

      setActiveI18nState("en", en);
      expect(getCurrentLocale()).toBe("en");
      expect(getCurrentDictionary()).toBe(en);
    });

    it("src/client/i18n/context.tsx 严格保持 en.ts 按需懒加载，不静态导入 en.ts", () => {
      const ctxSource = readFileSync(
        resolve(ROOT, "src/client/i18n/context.tsx"),
        "utf8",
      );
      expect(ctxSource).toContain('import("./dictionaries/en")');
      expect(ctxSource).not.toMatch(/^\s*import\s+.*from\s+["']\.\/dictionaries\/en["']/m);
    });

    it("resolveLocalizedApiErrorMessage 按标准错误码、状态码与网络异常正确映射中英文", () => {
      expect(
        resolveLocalizedApiErrorMessage(
          { status: 409, code: "CONFERENCE_SLOT_FULL" },
          zhCN,
          { locale: "zh-CN" },
        ),
      ).toBe(zhCN.errors.CONFERENCE_SLOT_FULL);
      expect(
        resolveLocalizedApiErrorMessage(
          { status: 409, code: "CONFERENCE_SLOT_FULL" },
          en,
          { locale: "en" },
        ),
      ).toBe(en.errors.CONFERENCE_SLOT_FULL);

      const statusCases: Array<[number, keyof typeof zhCN.errors]> = [
        [401, "UNAUTHORIZED"],
        [403, "FORBIDDEN"],
        [404, "NOT_FOUND"],
        [408, "REQUEST_TIMEOUT"],
        [413, "FILE_TOO_LARGE"],
        [429, "RATE_LIMITED"],
        [500, "INTERNAL_ERROR"],
        [503, "INTERNAL_ERROR"],
      ];
      for (const [status, key] of statusCases) {
        expect(resolveLocalizedApiErrorMessage({ status }, zhCN)).toBe(zhCN.errors[key]);
        expect(resolveLocalizedApiErrorMessage({ status }, en)).toBe(en.errors[key]);
      }

      expect(
        resolveLocalizedApiErrorMessage({ isNetworkError: true }, zhCN),
      ).toBe(zhCN.errors.NETWORK_ERROR);
      expect(
        resolveLocalizedApiErrorMessage({ status: 422, code: "UNKNOWN_CUSTOM_CODE" }, zhCN),
      ).toBe(zhCN.errors.GENERIC);
    });
  });

  describe("2. requestJson / requestFormData / requestBlob / streamSSEPost 边界本地化与 rawMessage 保留", () => {
    it("简体中文与英文模式下标准错误码与状态码均自动本地化，同时保留后端英文 rawMessage", async () => {
      const scenarios = [
        {
          status: 409,
          code: "CONFERENCE_SLOT_FULL",
          raw: "Conference slot is already full",
          expectedKey: "CONFERENCE_SLOT_FULL" as const,
        },
        {
          status: 401,
          code: undefined,
          raw: "Unauthorized session",
          expectedKey: "UNAUTHORIZED" as const,
        },
        {
          status: 403,
          code: undefined,
          raw: "Forbidden resource",
          expectedKey: "FORBIDDEN" as const,
        },
        {
          status: 404,
          code: undefined,
          raw: "Not found",
          expectedKey: "NOT_FOUND" as const,
        },
        {
          status: 408,
          code: undefined,
          raw: "Gateway timeout",
          expectedKey: "REQUEST_TIMEOUT" as const,
        },
        {
          status: 413,
          code: undefined,
          raw: "Payload too large",
          expectedKey: "FILE_TOO_LARGE" as const,
        },
        {
          status: 429,
          code: undefined,
          raw: "Too many requests",
          expectedKey: "RATE_LIMITED" as const,
        },
        {
          status: 500,
          code: undefined,
          raw: "pq: deadlock detected",
          expectedKey: "INTERNAL_ERROR" as const,
        },
      ];

      for (const s of scenarios) {
        globalThis.fetch = vi.fn(async () =>
          new Response(
            JSON.stringify({
              error: {
                ...(s.code ? { code: s.code } : {}),
                message: s.raw,
              },
            }),
            {
              status: s.status,
              headers: {
                "content-type": "application/json",
                "x-request-id": `req-${s.status}`,
              },
            },
          ),
        ) as unknown as typeof fetch;

        // 简体中文模式：展示中文友好文案，不泄漏英文原文
        setActiveI18nState("zh-CN");
        let zhErr: unknown;
        try {
          await requestJson("/parent/conferences/book", { method: "POST", maxRetries: 0 });
        } catch (err) {
          zhErr = err;
        }
        expect(zhErr).toBeInstanceOf(ApiError);
        const zhApiErr = zhErr as ApiError;
        expect(zhApiErr.message).toBe(zhCN.errors[s.expectedKey]);
        expect(zhApiErr.rawMessage).toBe(s.raw);
        expect(zhApiErr.requestId).toBe(`req-${s.status}`);

        // 与显式 getLocalizedErrorMessage / getLocalizedErrorInfo 兼容无二次拼接
        expect(getLocalizedErrorMessage(zhApiErr, zhCN)).toBe(zhCN.errors[s.expectedKey]);
        expect(getLocalizedErrorInfo(zhApiErr, zhCN).requestId).toBe(`req-${s.status}`);

        // 英文模式：自动切换为 en.ts 文案
        setActiveI18nState("en", en);
        let enErr: unknown;
        try {
          await requestJson("/parent/conferences/book", { method: "POST", maxRetries: 0 });
        } catch (err) {
          enErr = err;
        }
        expect(enErr).toBeInstanceOf(ApiError);
        expect((enErr as ApiError).message).toBe(en.errors[s.expectedKey]);
        expect((enErr as ApiError).rawMessage).toBe(s.raw);
      }
    });

    it("底层 fetch 抛出 TypeError 时统一包装为 NETWORK_ERROR 的本地化 ApiError 并保留 rawMessage", async () => {
      globalThis.fetch = vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch;

      setActiveI18nState("zh-CN");

      const invokeCases: Array<() => Promise<unknown>> = [
        () => requestJson("/teacher/classes", { maxRetries: 0 }),
        () => requestFormData("/storage/upload", new FormData()),
        () => requestBlob("/reports/export"),
        () =>
          streamAIChat({
            messages: [{ role: "user", content: "hello" }],
          }),
      ];

      for (const invoke of invokeCases) {
        let caught: unknown;
        try {
          await invoke();
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(ApiError);
        const apiErr = caught as ApiError;
        expect(apiErr.code).toBe("NETWORK_ERROR");
        expect(apiErr.message).toBe(zhCN.errors.NETWORK_ERROR);
        expect(apiErr.rawMessage).toBe("Failed to fetch");
      }

      setActiveI18nState("en", en);
      await expect(requestJson("/teacher/classes", { maxRetries: 0 })).rejects.toMatchObject({
        code: "NETWORK_ERROR",
        message: en.errors.NETWORK_ERROR,
        rawMessage: "Failed to fetch",
      });
    });

    it("requestJson 超时产生 408 REQUEST_TIMEOUT 本地化 ApiError 并保留原始超时文本", async () => {
      globalThis.fetch = vi.fn(
        (_input: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(createAbortError("The operation was aborted."));
            });
          }),
      ) as unknown as typeof fetch;

      setActiveI18nState("zh-CN");
      let caught: unknown;
      try {
        await requestJson("/teacher/slow", { timeoutMs: 15, maxRetries: 0 });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ApiError);
      const apiErr = caught as ApiError;
      expect(apiErr.status).toBe(408);
      expect(apiErr.code).toBe("REQUEST_TIMEOUT");
      expect(apiErr.message).toBe(zhCN.errors.REQUEST_TIMEOUT);
      expect(apiErr.rawMessage).toBe("Request timed out");
    });

    it("AbortError 与 OfflineQueuedError 严格保持原样透传，绝不被包装为 ApiError", async () => {
      // 1) AbortError 透传
      const controller = new AbortController();
      controller.abort();
      globalThis.fetch = vi.fn(async () => {
        throw createAbortError("user aborted");
      }) as unknown as typeof fetch;

      for (const invoke of [
        () => requestJson("/teacher/classes", { signal: controller.signal, maxRetries: 0 }),
        () => requestFormData("/storage/upload", new FormData(), { signal: controller.signal }),
        () => requestBlob("/reports/export", { signal: controller.signal }),
        () =>
          streamAIChat(
            { messages: [{ role: "user", content: "hi" }] },
            { signal: controller.signal },
          ),
      ]) {
        let caught: unknown;
        try {
          await invoke();
        } catch (err) {
          caught = err;
        }
        expect(caught).not.toBeInstanceOf(ApiError);
        expect(isAbortError(caught)).toBe(true);
      }

      // 2) OfflineQueuedError 透传
      await offlineWriteQueue.setScope({ userId: "u_1", schoolId: "sch_1" });
      globalThis.fetch = vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch;

      let queuedErr: unknown;
      try {
        await requestJson("/teacher/grades", {
          method: "POST",
          body: JSON.stringify({ score: 95 }),
          offlineQueue: {
            enabled: true,
            label: "保存成绩",
            category: "grading",
          },
        });
      } catch (err) {
        queuedErr = err;
      }
      expect(queuedErr).toBeInstanceOf(OfflineQueuedError);
      expect(queuedErr).not.toBeInstanceOf(ApiError);
    });
  });

  describe("3. 遥测 reportApiError 诊断上下文保留", () => {
    it("5xx 服务端异常与网络异常触发 reportApiError 时完整保留原始 rawMessage 与 requestId", async () => {
      const telemetryEvents: ClientErrorEvent[] = [];

      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

        if (url.includes("/telemetry/client-errors")) {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as {
            events?: ClientErrorEvent[];
          };
          telemetryEvents.push(...(parsed.events ?? []));
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }

        if (url.includes("/teacher/broken-500")) {
          return new Response(
            JSON.stringify({
              error: {
                code: "INTERNAL_ERROR",
                message: "database connection pool exhausted",
              },
            }),
            {
              status: 500,
              headers: {
                "content-type": "application/json",
                "x-request-id": "req-diag-500",
              },
            },
          );
        }

        throw new TypeError("Failed to fetch: ECONNRESET");
      }) as unknown as typeof fetch;

      setActiveI18nState("zh-CN");

      await expect(
        requestJson("/teacher/broken-500", { method: "POST", maxRetries: 0 }),
      ).rejects.toMatchObject({
        message: zhCN.errors.INTERNAL_ERROR,
        rawMessage: "database connection pool exhausted",
        requestId: "req-diag-500",
      });

      await expect(
        requestJson("/teacher/offline-net", { method: "POST", maxRetries: 0 }),
      ).rejects.toMatchObject({
        code: "NETWORK_ERROR",
        message: zhCN.errors.NETWORK_ERROR,
        rawMessage: "Failed to fetch: ECONNRESET",
      });

      flushErrorReports(false);

      const serverEvent = telemetryEvents.find((e) => e.requestId === "req-diag-500");
      expect(serverEvent).toBeDefined();
      expect(serverEvent?.message).toBe("database connection pool exhausted");
      expect(serverEvent?.httpStatus).toBe(500);

      const networkEvent = telemetryEvents.find((e) =>
        e.message.includes("Failed to fetch: ECONNRESET"),
      );
      expect(networkEvent).toBeDefined();
      expect(networkEvent?.metadata?.code).toBe("NETWORK_ERROR");
    });
  });

  describe("4. ESLint 静态防回归门禁（trieduos/no-unlocalized-api-error）", () => {
    it("拦截在 src/client/lib/api.ts 中直接构造或传入裸英文文案的 new ApiError(...)", async () => {
      const configUrl = pathToFileURL(resolve(ROOT, "eslint.config.js")).href;
      const { triEduCraftPlugin } = (await import(/* @vite-ignore */ configUrl)) as {
        triEduCraftPlugin: ESLint.Plugin;
      };
      const linter = new Linter({ configType: "flat" });
      const ruleConfig = [
        {
          files: ["**/*.{ts,tsx}"],
          languageOptions: {
            parser: tseslint.parser,
            ecmaVersion: 2022 as const,
            sourceType: "module" as const,
          },
          plugins: {
            trieduos: triEduCraftPlugin,
          },
          rules: {
            "trieduos/no-unlocalized-api-error": "error" as const,
          },
        },
      ];

      const directInApiViolations = linter.verify(
        'export function bad() { throw new ApiError(500, "Something failed", "INTERNAL_ERROR"); }\n',
        ruleConfig,
        { filename: resolve(ROOT, "src/client/lib/api.ts") },
      );
      expect(
        directInApiViolations.some((m) => m.ruleId === "trieduos/no-unlocalized-api-error"),
      ).toBe(true);

      const bareEnglishInClientViolations = linter.verify(
        'export function bad() { throw new ApiError(408, "Request timed out", "REQUEST_TIMEOUT"); }\n',
        ruleConfig,
        { filename: resolve(ROOT, "src/client/features/parent/TestProbe.ts") },
      );
      expect(
        bareEnglishInClientViolations.some((m) => m.ruleId === "trieduos/no-unlocalized-api-error"),
      ).toBe(true);

      const localizedFactoryClean = linter.verify(
        'function createLocalizedApiError(msg: string, raw: string) { return new ApiError(500, msg, "INTERNAL_ERROR", undefined, undefined, raw); }\n',
        ruleConfig,
        { filename: resolve(ROOT, "src/client/lib/api.ts") },
      );
      expect(
        localizedFactoryClean.some((m) => m.ruleId === "trieduos/no-unlocalized-api-error"),
      ).toBe(false);

      // 静态源码门禁：确保 eslint.config.js 已注册该规则且 api.ts 不含裸英文 new ApiError
      const eslintSrc = readFileSync(resolve(ROOT, "eslint.config.js"), "utf8");
      expect(eslintSrc).toContain('"trieduos/no-unlocalized-api-error": "error"');

      const apiSrc = readFileSync(resolve(ROOT, "src/client/lib/api.ts"), "utf8");
      const apiDirectViolations = linter.verify(apiSrc, ruleConfig, {
        filename: resolve(ROOT, "src/client/lib/api.ts"),
      });
      expect(
        apiDirectViolations.filter((m) => m.ruleId === "trieduos/no-unlocalized-api-error"),
      ).toEqual([]);
    });
  });
});
