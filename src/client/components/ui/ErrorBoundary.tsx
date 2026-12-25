import { AlertTriangle, Check, Copy, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { reportError } from "../../lib/errorReporter";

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

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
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
    this.setState({ eventId, requestId, copied: false });
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && haveResetKeysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.setState({ hasError: false });
    }
  }

  private handleCopyTrace = () => {
    const parts: string[] = [];
    if (this.state.eventId) parts.push(`eventId=${this.state.eventId}`);
    if (this.state.requestId) parts.push(`requestId=${this.state.requestId}`);
    const text = parts.join(" ");
    if (!text) return;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(() => {
        this.setState({ copied: true });
      }).catch(() => {});
    }
  };

  private handleReset = () => {
    this.setState({ hasError: false, eventId: undefined, requestId: undefined, copied: false });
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
        ? isZh ? "已复制" : "Copied"
        : isZh ? "复制追踪号" : "Copy ID";

      return (
        <div className="flex min-h-[320px] flex-col items-center justify-center rounded-2xl border border-[var(--tone-danger-border)] bg-[var(--surface-card)] p-8 text-center shadow-sm">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-lg font-bold text-[var(--ink-primary)]">{title}</h2>
          <p className="mt-2 max-w-md text-sm text-[var(--ink-secondary)]">{description}</p>
          {(this.state.eventId || this.state.requestId) && (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--ink-secondary)]">
              <span className="font-medium">{traceLabel}:</span>
              {this.state.eventId && (
                <code className="font-mono text-[var(--ink-primary)]">{this.state.eventId}</code>
              )}
              {this.state.requestId && (
                <code className="font-mono text-[var(--ink-primary)]">req:{this.state.requestId}</code>
              )}
              <button
                type="button"
                onClick={this.handleCopyTrace}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-1 text-xs font-medium text-[var(--ink-primary)] transition hover:bg-[var(--surface-hover)]"
              >
                {this.state.copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copyLabel}</span>
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={this.handleReset}
            className="k12-btn-primary mt-5 inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white transition"
          >
            <RotateCcw className="h-4 w-4" />
            <span>{retryLabel}</span>
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
