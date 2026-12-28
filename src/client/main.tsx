import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/looseleaf.css";
import "./styles/tri-edu-theme.css";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { createReactRootErrorHandlers, initErrorReporter } from "./lib/errorReporter";

initErrorReporter();

const rootErrorHandlers = createReactRootErrorHandlers();

const rootElement = typeof document !== "undefined" ? document.getElementById("root") : null;
if (rootElement) {
  createRoot(rootElement, {
    onUncaughtError: rootErrorHandlers.onUncaughtError,
    onCaughtError: rootErrorHandlers.onCaughtError,
    onRecoverableError: rootErrorHandlers.onRecoverableError,
  }).render(
    <StrictMode>
      <ErrorBoundary scope="root" variant="page">
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}
