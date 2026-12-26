import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { initErrorReporter, isErrorReportedByBoundary, reportError } from "./lib/errorReporter";
import "./index.css";

initErrorReporter();

function reportReactRootError(
  errorType: "ReactUncaughtError" | "ReactCaughtError" | "ReactRecoverableError",
  error: unknown,
  componentStack?: string,
) {
  try {
    const errObj = error instanceof Error ? error : undefined;
    reportError({
      error,
      errorType,
      message: errObj?.message || (typeof error === "string" ? error : `Unhandled ${errorType}`),
      stack: errObj?.stack,
      componentStack,
      metadata: { reactHook: errorType },
    });
  } catch {
    // Telemetry must never break React root error callbacks
  }
}

createRoot(document.getElementById("root")!, {
  onUncaughtError: (error, errorInfo) => {
    reportReactRootError("ReactUncaughtError", error, errorInfo.componentStack);
  },
  onCaughtError: (error, errorInfo) => {
    if (isErrorReportedByBoundary(error)) return;
    reportReactRootError("ReactCaughtError", error, errorInfo.componentStack);
  },
  onRecoverableError: (error, errorInfo) => {
    reportReactRootError("ReactRecoverableError", error, errorInfo.componentStack);
  },
}).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
