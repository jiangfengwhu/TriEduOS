import { Component, type ErrorInfo, type ReactNode } from "react";
import { markErrorReportedByBoundary, reportError } from "../../lib/errorReporter";

interface AgentCardErrorBoundaryProps {
  fallback: ReactNode;
  children: ReactNode;
  cardType?: string;
  cardId?: string;
  cardTitle?: string;
  onError?: (error: Error, info: ErrorInfo) => void;
}

interface AgentCardErrorBoundaryState {
  hasError: boolean;
}

/**
 * Isolates rendering errors in registered generative UI card components so that
 * any malformed payload or runtime failure gracefully falls back to the generic card view
 * while automatically reporting sanitized telemetry.
 */
export class AgentCardErrorBoundary extends Component<
  AgentCardErrorBoundaryProps,
  AgentCardErrorBoundaryState
> {
  state: AgentCardErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(error?: Error): AgentCardErrorBoundaryState {
    markErrorReportedByBoundary(error);
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    markErrorReportedByBoundary(error);
    try {
      reportError({
        error,
        errorType: "AgentCardRenderError",
        message: error?.message || "Generative UI card render error",
        stack: error?.stack,
        componentStack: info.componentStack ?? undefined,
        metadata: {
          cardType: this.props.cardType ?? "unknown",
          ...(this.props.cardId ? { cardId: this.props.cardId } : {}),
          ...(this.props.cardTitle ? { cardTitle: this.props.cardTitle } : {}),
        },
      });
    } catch {
      // Telemetry must never break fallback rendering
    }
    this.props.onError?.(error, info);
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}
