import { AlertTriangle, Check, Copy, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { reportError, sanitizeErrorText, sanitizeUrl } from "../../lib/errorReporter";

const MAX_DIAGNOSTIC_STACK_LENGTH = 800;

export interface ErrorDiagnosticInput {
  errorName?: string;
  errorMessage?: string;
  stack?: string;
  componentStack?: string;
  route?: string;
  occurredAt?: string;
  eventId?: string;
  requestId?: string;
}

const EXTRA_SENSITIVE_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\b(cookie|set-cookie|authorization)\s*[:=]\s*[^\s;,\n]+/gi, "$1=[REDACTED]"],
  [/\b(session_id|sessionid|sid|csrf|xsrf|access_token|refresh_token)\s*[:=]\s*[^\s;,\n&]+/gi, "$1=[REDACTED]"],
];

function redactDiagnosticText(raw: string): string {
  let out = sanitizeErrorText(raw);
  for (const [pattern, replacement] of EXTRA_SENSITIVE_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen).trimEnd()}\n... [truncated]`;
}

/**
 * Produces a plain-text, PII/credential-redacted diagnostic summary suitable
 * for copying to the clipboard and sharing with school IT administrators.
 */
export function buildSanitizedDiagnosticSummary(input: ErrorDiagnosticInput): string {
  const lines: string[] = ["TriEduOS Diagnostic Summary"];
  lines.push(`Time: ${input.occurredAt || new Date().toISOString()}`);
  if (input.route) {
    lines.push(`Route: ${sanitizeUrl(input.route)}`);
  }
  if (input.eventId) {
    lines.push(`EventId: ${input.eventId}`);
  }
  if (input.requestId) {
    lines.push(`RequestId: ${input.requestId}`);
  }
  const safeName = redactDiagnosticText(input.errorName || "Error").trim() || "Error";
  const safeMessage = redactDiagnosticText(input.errorMessage || "Unexpected render error").trim();
  lines.push(`Error: ${safeName}: ${safeMessage}`);

  const rawStack = (input.componentStack || input.stack || "").trim();
  if (rawStack) {
    const safeStack = truncateText(redactDiagnosticText(rawStack), MAX_DIAGNOSTIC_STACK_LENGTH);
    lines.push("Stack:");
    lines.push(safeStack);
  }
  return lines.join("\n");
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy execCommand fallback
    }
  }
  if (typeof document !== "undefined" && document.body) {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    try {
      const ok = typeof document.execCommand === "function" && document.execCommand("copy");
      return Boolean(ok);
    } catch {
      return false;
    } finally {
      document.body.removeChild(textarea);
    }
  }
  return false;
}

export function haveResetKeysChanged(
  prevKeys?: ReadonlyArray<unknown>,
  nextKeys?: ReadonlyArray<unknown>,
): boolean {
  if (!prevKeys && !nextKeys) return false;
  if (!prevKeys || !nextKeys) return true;
  if (prevKeys.length !== nextKeys.length) return true;
  for (let i = 0; i < prevKeys.length; i++) {
    if (!Object.is(prevKeys[i], nextKeys[i])) {
      return true;
    }
  }
  return false;
}

interface ErrorBoundaryProps {
  children: ReactNode;
  title?: string;
  description?: string;
  retryLabel?: string;
  resetKeys?: ReadonlyArray<unknown>;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  eventId?: string;
  requestId?: string;
  diagnosticSummary?: string;
  copied?: boolean;
}

function extractRequestId(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as { requestId?: unknown; details?: { requestId?: unknown } };
  if (typeof candidate.requestId === "string" && candidate.requestId.trim()) {
    return candidate.requestId.trim();
  }
  if (typeof candidate.details?.requestId === "string" && candidate.details.requestId.trim()) {
    return candidate.details.requestId.trim();
  }
  return undefined;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(error?: Error): ErrorBoundaryState {
    const occurredAt = new Date().toISOString();
    const route =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/";
    return {
      hasError: true,
      eventId: undefined,
      requestId: undefined,
      diagnosticSummary: buildSanitizedDiagnosticSummary({
        errorName: error?.name,
        errorMessage: error?.message,
        stack: error?.stack,
        route,
        occurredAt,
      }),
      copied: false,
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[TriEduOS ErrorBoundary]", error, info.componentStack);
    const requestId = extractRequestId(error);
    const eventId = reportError({
      error,
      errorType: "ReactErrorBoundary",
      message: error?.message || "React component render error",
      stack: error?.stack,
      componentStack: info.componentStack ?? undefined,
      requestId,
    });
    const route =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/";
    const diagnosticSummary = buildSanitizedDiagnosticSummary({
      errorName: error?.name,
      errorMessage: error?.message,
      stack: error?.stack,
      componentStack: info.componentStack ?? undefined,
      route,
      occurredAt: new Date().toISOString(),
      eventId: eventId ?? undefined,
      requestId,
    });
    this.setState({ eventId: eventId ?? undefined, requestId, diagnosticSummary, copied: false });
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && haveResetKeysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.setState({ hasError: false });
    }
  }

  private handleCopyDiagnostics = () => {
    const text =
      this.state.diagnosticSummary ||
      buildSanitizedDiagnosticSummary({
        eventId: this.state.eventId,
        requestId: this.state.requestId,
      });
    if (!text) return;
    void copyTextWithFallback(text).then((ok) => {
      if (ok) {
        this.setState({ copied: true });
      }
    });
  };

  private handleReset = () => {
    this.setState({
      hasError: false,
      eventId: undefined,
      requestId: undefined,
      diagnosticSummary: undefined,
      copied: false,
    });
    if (this.props.onReset) {
      this.props.onReset();
    } else if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  override render() {
    if (this.state.hasError) {
      const isZh =
        typeof document !== "undefined"
          ? document.documentElement.lang !== "en"
          : true;
      const title =
        this.props.title ??
        (isZh ? "页面渲染遇到一点小问题" : "Something went wrong");
      const description =
        this.props.description ??
        (isZh
          ? "已自动隔离本次异常，您的数据不会丢失。请点击下方按钮重新加载工作台。"
          : "This error was safely isolated and your data is safe. Click below to reload the workspace.");
      const retryLabel =
        this.props.retryLabel ?? (isZh ? "重新加载" : "Reload Workspace");
      const traceLabel = isZh ? "错误追踪号" : "Error Reference";
      const copyLabel = this.state.copied
        ? isZh ? "已复制诊断信息" : "Diagnostics Copied"
        : isZh ? "复制诊断信息" : "Copy Diagnostics";

      return (
        <div className="flex min-h-[320px] flex-col items-center justify-center rounded-2xl border border-[var(--tone-danger-border)] bg-[var(--surface-card)] p-8 text-center shadow-sm">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-lg font-bold text-[var(--ink-primary)]">{title}</h2>
          <p className="mt-2 max-w-md text-sm text-[var(--ink-secondary)]">{description}</p>
          {(this.state.eventId || this.state.requestId) && (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--ink-secondary)]">
              <span className="font-medium">{traceLabel}:</span>
              {this.state.eventId && (
                <code className="font-mono text-[var(--ink-primary)]">{this.state.eventId}</code>
              )}
              {this.state.requestId && (
                <code className="font-mono text-[var(--ink-primary)]">req:{this.state.requestId}</code>
              )}
            </div>
          )}
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={this.handleReset}
              className="k12-btn-primary inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
            >
              <RotateCcw className="h-4 w-4" />
              <span>{retryLabel}</span>
            </button>
            <button
              type="button"
              onClick={this.handleCopyDiagnostics}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2.5 text-sm font-medium text-[var(--ink-primary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
            >
              {this.state.copied ? (
                <Check className="h-4 w-4 text-[var(--tone-success-ink)]" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
              <span>{copyLabel}</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
