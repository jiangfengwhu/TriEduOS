import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, Check, Copy, Home, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Desk } from "@/components/ui/desk";
import { Paper } from "@/components/ui/paper";
import {
  markErrorReportedByBoundary,
  reportClientError,
  sanitizeErrorText,
  sanitizeUrl,
} from "@/lib/errorReporter";

const MAX_DIAGNOSTIC_STACK_LENGTH = 1200;

export interface DiagnosticSummaryInput {
  errorName?: string;
  errorMessage?: string;
  stack?: string;
  componentStack?: string;
  route?: string;
  occurredAt?: string;
  eventId?: string;
  requestId?: string;
  scope?: string;
}

export function buildSanitizedDiagnosticSummary(input: DiagnosticSummaryInput): string {
  const lines: string[] = ["TriEduOS Diagnostic Summary"];
  if (input.scope) {
    lines.push(`Scope: ${sanitizeErrorText(input.scope, 64)}`);
  }
  if (input.eventId) {
    lines.push(`Event ID: ${sanitizeErrorText(input.eventId, 64)}`);
  }
  if (input.requestId) {
    lines.push(`Request ID: ${sanitizeErrorText(input.requestId, 128)}`);
  }
  if (input.route) {
    lines.push(`Route: ${sanitizeUrl(input.route)}`);
  }
  if (input.occurredAt) {
    lines.push(`Time: ${input.occurredAt}`);
  }
  const safeName = sanitizeErrorText(input.errorName || "Error", 80).trim() || "Error";
  const safeMessage =
    sanitizeErrorText(input.errorMessage || "Unknown render error", 400).trim() ||
    "Unknown render error";
  lines.push(`Error: ${safeName}: ${safeMessage}`);

  const rawStack = (input.componentStack || input.stack || "").trim();
  if (rawStack) {
    lines.push("Stack:");
    lines.push(sanitizeErrorText(rawStack, MAX_DIAGNOSTIC_STACK_LENGTH));
  }
  return lines.join("\n");
}

async function copyTextSafely(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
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

export interface ErrorBoundaryProps {
  children: ReactNode;
  scope?: string;
  variant?: "page" | "section";
  title?: string;
  description?: string;
  retryLabel?: string;
  homeLabel?: string;
  resetKeys?: ReadonlyArray<unknown>;
  onReset?: () => void;
  onGoHome?: () => void;
}

export interface ErrorBoundaryState {
  hasError: boolean;
  eventId?: string;
  requestId?: string;
  diagnosticSummary?: string;
  copied: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = {
    hasError: false,
    copied: false,
  };

  static getDerivedStateFromError(error?: Error): ErrorBoundaryState {
    markErrorReportedByBoundary(error);
    const route =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/";
    return {
      hasError: true,
      eventId: undefined,
      requestId: extractRequestId(error),
      diagnosticSummary: buildSanitizedDiagnosticSummary({
        errorName: error?.name,
        errorMessage: error?.message,
        stack: error?.stack,
        route,
        occurredAt: new Date().toISOString(),
      }),
      copied: false,
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[TriEduOS ErrorBoundary]", error, info.componentStack);
    markErrorReportedByBoundary(error);
    const requestId = extractRequestId(error);
    const scope = this.props.scope ?? "app";
    const eventId = reportClientError({
      error,
      errorType: "ReactErrorBoundary",
      message: error?.message || "React component render error",
      stack: error?.stack,
      componentStack: info.componentStack ?? undefined,
      requestId,
      metadata: { scope },
    });
    const route =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/";
    const diagnosticSummary = buildSanitizedDiagnosticSummary({
      scope,
      errorName: error?.name,
      errorMessage: error?.message,
      stack: error?.stack,
      componentStack: info.componentStack ?? undefined,
      route,
      occurredAt: new Date().toISOString(),
      eventId,
      requestId,
    });
    this.setState({
      eventId,
      requestId,
      diagnosticSummary,
      copied: false,
    });
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && haveResetKeysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.setState({
        hasError: false,
        eventId: undefined,
        requestId: undefined,
        diagnosticSummary: undefined,
        copied: false,
      });
    }
  }

  public handleReset = () => {
    this.setState({
      hasError: false,
      eventId: undefined,
      requestId: undefined,
      diagnosticSummary: undefined,
      copied: false,
    });
    if (this.props.onReset) {
      this.props.onReset();
    }
  };

  public handleGoHome = () => {
    this.setState({
      hasError: false,
      eventId: undefined,
      requestId: undefined,
      diagnosticSummary: undefined,
      copied: false,
    });
    if (this.props.onGoHome) {
      this.props.onGoHome();
    } else if (typeof window !== "undefined" && typeof window.location?.assign === "function") {
      window.location.assign("/");
    }
  };

  private handleCopyDiagnostics = () => {
    const text =
      this.state.diagnosticSummary ||
      buildSanitizedDiagnosticSummary({
        scope: this.props.scope,
        eventId: this.state.eventId,
        requestId: this.state.requestId,
      });
    if (!text) return;
    void copyTextSafely(text).then((ok) => {
      if (ok) {
        this.setState({ copied: true });
      }
    });
  };

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isZh =
      typeof document !== "undefined" ? document.documentElement.lang !== "en" : true;
    const scope = this.props.scope ?? "app";
    const variant = this.props.variant ?? "section";
    const title =
      this.props.title ??
      (isZh ? "这一页活页纸暂时卡住了" : "This looseleaf page hit a snag");
    const description =
      this.props.description ??
      (isZh
        ? "系统已自动隔离本次渲染异常，您的学习与教学数据不会丢失。可以尝试重试或返回首页。"
        : "This render error has been safely isolated so your work stays intact. Try retrying or returning home.");
    const retryLabel = this.props.retryLabel ?? (isZh ? "重试" : "Retry");
    const homeLabel = this.props.homeLabel ?? (isZh ? "返回首页" : "Back to Home");
    const traceLabel = isZh ? "故障追踪号" : "Error Reference";
    const copyLabel = this.state.copied
      ? isZh
        ? "已复制诊断摘要"
        : "Copied Summary"
      : isZh
        ? "复制诊断摘要"
        : "Copy Diagnostics";

    const card = (
      <Paper
        stock="paper"
        rules="ruled"
        tape="top"
        seed={`error-boundary-${scope}`}
        role="alert"
        data-testid={`error-boundary-${scope}`}
        className="mx-auto w-full max-w-lg space-y-5 p-6 text-center sm:p-8"
      >
        <div className="mx-auto flex size-12 items-center justify-center rounded-full border border-destructive/30 bg-destructive/10 text-destructive">
          <AlertTriangle className="size-6" aria-hidden="true" />
        </div>

        <div className="space-y-2">
          <h2 className="font-hand text-xl font-bold text-ink">{title}</h2>
          <p className="text-sm leading-relaxed text-pencil-text">{description}</p>
        </div>

        <svg
          data-ink="error-boundary-rule"
          aria-hidden="true"
          viewBox="0 0 240 10"
          className="mx-auto h-2.5 w-48 text-ink/25"
          fill="none"
        >
          <path
            d="M4 6 C 58 2, 118 8, 178 4 S 222 7, 236 5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>

        {(this.state.eventId || this.state.requestId) && (
          <div className="flex flex-wrap items-center justify-center gap-2 rounded-md border border-border/80 bg-muted/40 px-3 py-2 text-xs text-pencil-text">
            <span className="font-medium">{traceLabel}：</span>
            {this.state.eventId && (
              <code className="font-mono text-ink" data-testid="error-boundary-event-id">
                {this.state.eventId}
              </code>
            )}
            {this.state.requestId && (
              <code className="font-mono text-ink">req:{this.state.requestId}</code>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
          <Button
            type="button"
            variant="default"
            size="sm"
            seed={`error-retry-${scope}`}
            onClick={this.handleReset}
          >
            <RotateCcw className="size-4" aria-hidden="true" />
            <span>{retryLabel}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            seed={`error-home-${scope}`}
            onClick={this.handleGoHome}
          >
            <Home className="size-4" aria-hidden="true" />
            <span>{homeLabel}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            seed={`error-copy-${scope}`}
            onClick={this.handleCopyDiagnostics}
          >
            {this.state.copied ? (
              <Check className="size-4" aria-hidden="true" />
            ) : (
              <Copy className="size-4" aria-hidden="true" />
            )}
            <span>{copyLabel}</span>
          </Button>
        </div>
      </Paper>
    );

    if (variant === "page") {
      return (
        <Desk
          as="main"
          seed={`error-boundary-desk-${scope}`}
          className="flex min-h-svh items-center justify-center p-6"
        >
          {card}
        </Desk>
      );
    }

    return <div className="flex min-h-[320px] w-full items-center justify-center p-4">{card}</div>;
  }
}

export default ErrorBoundary;
