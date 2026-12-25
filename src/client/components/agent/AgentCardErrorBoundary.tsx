import { Component, type ErrorInfo, type ReactNode } from "react";

interface AgentCardErrorBoundaryProps {
  fallback: ReactNode;
  children: ReactNode;
  onError?: (error: Error, info: ErrorInfo) => void;
}

interface AgentCardErrorBoundaryState {
  hasError: boolean;
}

/**
 * Isolates rendering errors in registered generative UI card components so that
 * any malformed payload or runtime failure gracefully falls back to the generic card view.
 */
export class AgentCardErrorBoundary extends Component<
  AgentCardErrorBoundaryProps,
  AgentCardErrorBoundaryState
> {
  state: AgentCardErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): AgentCardErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onError?.(error, info);
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}
