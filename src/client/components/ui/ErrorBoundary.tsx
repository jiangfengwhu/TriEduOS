import { AlertTriangle, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";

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
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[TriEduOS ErrorBoundary]", error, info.componentStack);
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && haveResetKeysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.setState({ hasError: false });
    }
  }

  private handleReset = () => {
    this.setState({ hasError: false });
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

      return (
        <div className="flex min-h-[320px] flex-col items-center justify-center rounded-2xl border border-[var(--tone-danger-border)] bg-[var(--surface-card)] p-8 text-center shadow-sm">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-lg font-bold text-[var(--ink-primary)]">{title}</h2>
          <p className="mt-2 max-w-md text-sm text-[var(--ink-secondary)]">{description}</p>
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
