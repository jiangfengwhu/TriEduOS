import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildSanitizedDiagnosticSummary,
  ErrorBoundary,
  haveResetKeysChanged,
  type ErrorBoundaryProps,
  type ErrorBoundaryState,
} from "@/components/ErrorBoundary";
import {
  __resetErrorReporterForTests,
  createReactRootErrorHandlers,
  flushErrorReports,
  getErrorReporterContext,
  initErrorReporter,
  isErrorReportedByBoundary,
  markErrorReportedByBoundary,
  MAX_TELEMETRY_BATCH_BYTES,
  reportClientError,
  sanitizeErrorText,
  sanitizeMetadata,
  setErrorReporterContext,
  splitEventsIntoByteChunks,
  type ClientErrorEvent,
} from "@/lib/errorReporter";

const ROOT = resolve(process.cwd());
const CLIENT_DIR = resolve(ROOT, "src/client");

function captureFlushedEvents(): ClientErrorEvent[] {
  const sent: ClientErrorEvent[] = [];
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (typeof init?.body === "string") {
      const parsed = JSON.parse(init.body) as { events?: ClientErrorEvent[] };
      if (Array.isArray(parsed.events)) {
        sent.push(...parsed.events);
      }
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return sent;
}

describe("前端可观测性与错误捕获底座 (Wave 50A)", () => {
  beforeEach(() => {
    __resetErrorReporterForTests();
  });

  afterEach(() => {
    __resetErrorReporterForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("1. errorReporter 递归脱敏与 K12 敏感字段保护", () => {
    it("对嵌套对象、数组与嵌套 JSON 字符串中的凭据及 K12 字段执行递归脱敏", () => {
      const nestedMeta = {
        action: "submit-login",
        payload: {
          password: "SuperSecretPassword!99",
          token: "tok_abc1234567890",
          secret: "my-client-secret",
          link_code: "LINK-8899",
          invite_code: "INV-2026",
          student_no: "2026010203",
          contact: {
            phone: "13812345678",
            email: "teacher.zhang@school.edu.cn",
            note: "请联系 13987654321 或 parent@example.com，Bearer eyJhbGciOiJIUzI1NiJ9.abcdef12.sig12345",
          },
          items: [
            { apiKey: "sk-1234567890abcdef", safeLabel: "数学作业" },
            '{"password":"inline-pass","link_code":"L-999","invite_code":"C-888","student_no":2026999,"note":"ok"}',
          ],
        },
      };

      const sanitized = sanitizeMetadata(nestedMeta);
      const serialized = JSON.stringify(sanitized);

      expect(serialized).not.toContain("SuperSecretPassword!99");
      expect(serialized).not.toContain("tok_abc1234567890");
      expect(serialized).not.toContain("my-client-secret");
      expect(serialized).not.toContain("LINK-8899");
      expect(serialized).not.toContain("INV-2026");
      expect(serialized).not.toContain("2026010203");
      expect(serialized).not.toContain("13812345678");
      expect(serialized).not.toContain("13987654321");
      expect(serialized).not.toContain("teacher.zhang@school.edu.cn");
      expect(serialized).not.toContain("parent@example.com");
      expect(serialized).not.toContain("sk-1234567890abcdef");
      expect(serialized).not.toContain("inline-pass");
      expect(serialized).not.toContain("L-999");
      expect(serialized).not.toContain("C-888");
      expect(serialized).not.toContain("2026999");
      expect(serialized).not.toContain("eyJhbGciOiJIUzI1NiJ9");

      // 非敏感业务字段应保留，便于排查
      expect(serialized).toContain("submit-login");
      expect(serialized).toContain("数学作业");
      expect(serialized).toContain("[REDACTED]");
    });

    it("安全处理循环引用与超深嵌套对象，绝不抛出异常", () => {
      const circular: Record<string, unknown> = { name: "node", token: "secret-tok" };
      circular.self = circular;

      const deep: Record<string, unknown> = {
        l1: { l2: { l3: { l4: { l5: { l6: { l7: { password: "too-deep-secret" } } } } } } },
      };

      const sanitizedCircular = sanitizeMetadata(circular);
      expect(sanitizedCircular).toEqual({
        name: "node",
        token: "[REDACTED]",
        self: "[CIRCULAR]",
      });

      const sanitizedDeep = sanitizeMetadata(deep);
      const serializedDeep = JSON.stringify(sanitizedDeep);
      expect(serializedDeep).toContain("[MAX_DEPTH]");
      expect(serializedDeep).not.toContain("too-deep-secret");
    });

    it("sanitizeErrorText 正确脱敏 JSON 双引号键值对、手机号与邮箱", () => {
      const raw =
        'Request failed: {"password":"p@ss","link_code":"L123","invite_code":"C456","student_no":2026001,"phone":"13800138000"} user=alice@school.cn';
      const cleaned = sanitizeErrorText(raw);

      expect(cleaned).not.toContain("p@ss");
      expect(cleaned).not.toContain("L123");
      expect(cleaned).not.toContain("C456");
      expect(cleaned).not.toContain("2026001");
      expect(cleaned).not.toContain("13800138000");
      expect(cleaned).not.toContain("alice@school.cn");
      expect(cleaned).toContain("[REDACTED]");
      expect(cleaned).toContain("[REDACTED_EMAIL]");
    });
  });

  describe("2. 异常上报去重、节流、上下文注入与分片契约", () => {
    it("在去重窗口内丢弃重复指纹，并受每分钟最大上报条数节流保护", () => {
      const sent = captureFlushedEvents();
      initErrorReporter({
        dedupWindowMs: 10_000,
        maxEventsPerMinute: 3,
        flushIntervalMs: 60_000,
      });

      setErrorReporterContext({
        role: "teacher",
        activeTab: "assignments",
        locale: "zh-CN",
        authenticated: true,
        route: "/teacher/assignments",
      });
      expect(getErrorReporterContext().role).toBe("teacher");

      // 相同异常连续上报 3 次，应去重为 1 条
      reportClientError({ errorType: "RenderError", message: "Duplicate crash #1001" });
      reportClientError({ errorType: "RenderError", message: "Duplicate crash #1002" });
      reportClientError({ errorType: "RenderError", message: "Duplicate crash #1003" });

      // 不同异常继续上报，最多再放行 2 条（总计 3 条），第 4 条被节流丢弃
      reportClientError({ errorType: "AlphaError", message: "First distinct error" });
      reportClientError({ errorType: "BetaError", message: "Second distinct error" });
      reportClientError({ errorType: "GammaError", message: "Third distinct error should be throttled" });

      flushErrorReports(false);

      expect(sent).toHaveLength(3);
      expect(sent.map((e) => e.errorType)).toEqual(["RenderError", "AlphaError", "BetaError"]);
      expect(sent[0]?.metadata).toMatchObject({
        role: "teacher",
        activeTab: "assignments",
        locale: "zh-CN",
      });
    });

    it("过滤遥测自循环路径与 AbortError，并维持 28 KiB 批量分片上限", () => {
      const sent = captureFlushedEvents();
      initErrorReporter({ flushIntervalMs: 60_000 });

      const abortErr = new Error("The operation was aborted");
      abortErr.name = "AbortError";
      reportClientError({ error: abortErr });
      reportClientError({ route: "/api/v1/telemetry/client-errors", message: "self loop" });
      flushErrorReports(false);
      expect(sent).toHaveLength(0);

      const bigEvents: ClientErrorEvent[] = Array.from({ length: 12 }, (_, idx) => ({
        eventId: `evt_${idx}`,
        errorType: "ChunkTestError",
        message: "x".repeat(4000),
        route: "/test",
        releaseVersion: "test",
      }));
      const chunks = splitEventsIntoByteChunks(bigEvents, MAX_TELEMETRY_BATCH_BYTES);
      expect(chunks.length).toBeGreaterThan(1);
      for (const chunk of chunks) {
        expect(Buffer.byteLength(chunk, "utf8")).toBeLessThanOrEqual(MAX_TELEMETRY_BATCH_BYTES);
      }
    });
  });

  describe("3. ErrorBoundary 崩溃隔离、恢复与脱敏诊断摘要", () => {
    it("捕获异常后标记防重、上报 reportClientError，并渲染 Looseleaf 降级卡片（含重试与返回首页）", () => {
      const sent = captureFlushedEvents();
      const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      initErrorReporter({ flushIntervalMs: 60_000 });

      const onReset = vi.fn();
      const onGoHome = vi.fn();
      const props: ErrorBoundaryProps = {
        scope: "teacher-workbench",
        variant: "section",
        resetKeys: ["u1", "teacher", "gradebook"],
        onReset,
        onGoHome,
        children: createElement("div", null, "正常内容"),
      };

      const boundary = new ErrorBoundary(props);
      boundary.setState = ((partial: Partial<ErrorBoundaryState>) => {
        boundary.state = {
          ...boundary.state,
          ...(typeof partial === "function"
            ? (partial as (s: ErrorBoundaryState) => Partial<ErrorBoundaryState>)(boundary.state)
            : partial),
        };
      }) as typeof boundary.setState;

      const crashError = Object.assign(
        new Error('Crash with {"password":"secret","student_no":"2026001"} and 13812345678'),
        { requestId: "req-test-50a" },
      );

      // 模拟 React 错误边界生命周期
      boundary.state = ErrorBoundary.getDerivedStateFromError(crashError);
      expect(boundary.state.hasError).toBe(true);
      expect(isErrorReportedByBoundary(crashError)).toBe(true);

      boundary.componentDidCatch(crashError, { componentStack: "\n    at GradebookTable" });
      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(boundary.state.eventId).toMatch(/^evt_/);
      expect(boundary.state.diagnosticSummary).not.toContain("secret");
      expect(boundary.state.diagnosticSummary).not.toContain("2026001");
      expect(boundary.state.diagnosticSummary).not.toContain("13812345678");

      // 渲染降级卡片，校验 Looseleaf Paper、手绘 <svg data-ink>、重试与返回首页按钮
      const fallbackHtml = renderToStaticMarkup(boundary.render() as React.ReactElement);
      expect(fallbackHtml).toContain('data-slot="paper"');
      expect(fallbackHtml).toContain('data-ink="error-boundary-rule"');
      expect(fallbackHtml).toContain("重试");
      expect(fallbackHtml).toContain("返回首页");
      expect(fallbackHtml).toContain(boundary.state.eventId!);

      // 点击「重试」恢复
      boundary.handleReset();
      expect(boundary.state.hasError).toBe(false);
      expect(onReset).toHaveBeenCalledTimes(1);

      // 再次崩溃后点击「返回首页」恢复
      boundary.state = ErrorBoundary.getDerivedStateFromError(new Error("Second crash"));
      expect(boundary.state.hasError).toBe(true);
      boundary.handleGoHome();
      expect(boundary.state.hasError).toBe(false);
      expect(onGoHome).toHaveBeenCalledTimes(1);

      // 再次崩溃后切换 resetKeys（如切换标签页）自动重置
      boundary.state = ErrorBoundary.getDerivedStateFromError(new Error("Tab crash"));
      expect(boundary.state.hasError).toBe(true);
      Object.assign(boundary, { props: { ...props, resetKeys: ["u1", "teacher", "overview"] } });
      boundary.componentDidUpdate(props);
      expect(boundary.state.hasError).toBe(false);

      flushErrorReports(false);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.errorType).toBe("ReactErrorBoundary");
      expect(sent[0]?.requestId).toBe("req-test-50a");
      expect(sent[0]?.metadata).toMatchObject({ scope: "teacher-workbench" });
      expect(sent[0]?.message).not.toContain("secret");
      expect(sent[0]?.message).not.toContain("2026001");
      expect(sent[0]?.message).not.toContain("13812345678");
    });

    it("haveResetKeysChanged 与 buildSanitizedDiagnosticSummary 行为准确且不泄露敏感值", () => {
      expect(haveResetKeysChanged(["a", 1], ["a", 1])).toBe(false);
      expect(haveResetKeysChanged(["a", 1], ["a", 2])).toBe(true);
      expect(haveResetKeysChanged(undefined, ["a"])).toBe(true);

      const summary = buildSanitizedDiagnosticSummary({
        scope: "student-workbench",
        eventId: "evt_demo",
        route: "/student?token=tok_secret&tab=mistakes",
        errorName: "TypeError",
        errorMessage: 'Failed for {"link_code":"L888","invite_code":"C777"} mail@school.cn',
      });
      expect(summary).toContain("Scope: student-workbench");
      expect(summary).toContain("Event ID: evt_demo");
      expect(summary).not.toContain("tok_secret");
      expect(summary).not.toContain("L888");
      expect(summary).not.toContain("C777");
      expect(summary).not.toContain("mail@school.cn");
    });
  });

  describe("4. React 19 根错误钩子运行时与入口接线契约", () => {
    it("createReactRootErrorHandlers 将未捕获/已捕获/可恢复错误上报至 reportClientError 并跳过已被边界上报的异常", () => {
      const sent = captureFlushedEvents();
      initErrorReporter({ flushIntervalMs: 60_000 });
      const handlers = createReactRootErrorHandlers();

      handlers.onUncaughtError(new Error("Uncaught root crash"), {
        componentStack: "\n    at App",
      });

      const boundaryHandledErr = new Error("Already reported by ErrorBoundary");
      markErrorReportedByBoundary(boundaryHandledErr);
      handlers.onCaughtError(boundaryHandledErr, { componentStack: "\n    at StudentWorkbench" });

      handlers.onCaughtError(new Error("Caught by third-party boundary"), {
        componentStack: "\n    at CustomBoundary",
      });

      handlers.onRecoverableError(new Error("Hydration recoverable mismatch"), {
        componentStack: "\n    at Desk",
      });

      flushErrorReports(false);

      expect(sent.map((e) => e.errorType)).toEqual([
        "ReactUncaughtError",
        "ReactCaughtError",
        "ReactRecoverableError",
      ]);
      expect(sent.some((e) => e.message.includes("Already reported by ErrorBoundary"))).toBe(false);
    });

    it("main.tsx 与 App.tsx 完整接入 initErrorReporter、React 19 根钩子、上下文同步与分层 ErrorBoundary", () => {
      const mainSrc = readFileSync(resolve(CLIENT_DIR, "main.tsx"), "utf8");
      const appSrc = readFileSync(resolve(CLIENT_DIR, "App.tsx"), "utf8");

      expect(mainSrc).toContain("initErrorReporter()");
      expect(mainSrc).toContain("onUncaughtError");
      expect(mainSrc).toContain("onCaughtError");
      expect(mainSrc).toContain("onRecoverableError");
      expect(mainSrc).toContain("<ErrorBoundary");

      expect(appSrc).toContain("setErrorReporterContext(");
      expect(appSrc).toContain('scope="app-root"');
      expect(appSrc).toContain('scope="teacher-workbench"');
      expect(appSrc).toContain('scope="student-workbench"');
      expect(appSrc).toContain('scope="parent-workbench"');
    });
  });
});
