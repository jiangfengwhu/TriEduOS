import { AlertTriangle, Check, Copy, KeyRound, RefreshCw } from "lucide-react";
import { useState } from "react";
import { openAISettingsModal } from "../../lib/errors";
import { buildSanitizedDiagnosticSummary } from "./ErrorBoundary";

export interface InlineErrorAlertProps {
  message: string;
  requestId?: string;
  errorCode?: string;
  route?: string;
  diagnosticSummary?: string;
  retryLabel?: string;
  onRetry?: () => void;
  onDismiss?: () => void;
  dismissLabel?: string;
  className?: string;
}

async function copyDiagnosticsText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to legacy textarea copy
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

export function InlineErrorAlert({
  message,
  requestId,
  errorCode,
  route,
  diagnosticSummary,
  retryLabel,
  onRetry,
  onDismiss,
  dismissLabel,
  className = "",
}: InlineErrorAlertProps) {
  const [copied, setCopied] = useState(false);

  const isZh =
    typeof document !== "undefined" ? document.documentElement.lang !== "en" : true;
  const trimmedRequestId = requestId?.trim() || undefined;
  const showDiagnostics = Boolean(trimmedRequestId || diagnosticSummary);
  const isDailyQuotaExceeded = errorCode === "AI_DAILY_QUOTA_EXCEEDED";
  const byokRecoveryLabel = isZh ? "配置自有 API Key（BYOK）" : "Configure Own API Key (BYOK)";
  const traceLabel = isZh ? "追踪号" : "Request ID";
  const copyLabel = copied
    ? isZh
      ? "已复制诊断信息"
      : "Diagnostics Copied"
    : isZh
      ? "复制诊断信息"
      : "Copy Diagnostics";

  const handleCopy = () => {
    const resolvedRoute =
      route ??
      (typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/");
    const text =
      diagnosticSummary ||
      buildSanitizedDiagnosticSummary({
        errorName: errorCode || "ApiError",
        errorMessage: message,
        route: resolvedRoute,
        requestId: trimmedRequestId,
        occurredAt: new Date().toISOString(),
      });
    void copyDiagnosticsText(text).then((ok) => {
      if (ok) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2500);
      }
    });
  };

  return (
    <div
      role="alert"
      className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-4 py-3 text-sm text-[var(--tone-danger-ink)] ${className}`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--tone-danger-ink)]" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="min-w-0 break-words">{message}</p>
          {trimmedRequestId && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs opacity-90">
              <span className="font-medium">{traceLabel}:</span>
              <code
                data-testid="inline-error-request-id"
                className="rounded-md border border-[var(--tone-danger-border)] bg-[var(--surface-card)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-primary)]"
              >
                {trimmedRequestId}
              </code>
            </div>
          )}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {isDailyQuotaExceeded && (
          <button
            type="button"
            data-testid="inline-error-open-byok"
            onClick={() => openAISettingsModal("personal")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>{byokRecoveryLabel}</span>
          </button>
        )}
        {showDiagnostics && (
          <button
            type="button"
            data-testid="inline-error-copy-diagnostics"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--tone-danger-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-primary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-[var(--tone-success-ink)]" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{copyLabel}</span>
          </button>
        )}
        {onRetry && retryLabel && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 rounded-xl bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{retryLabel}</span>
          </button>
        )}
        {onDismiss && dismissLabel && (
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-medium text-[var(--tone-danger-ink)] transition hover:bg-[var(--surface-hover)]"
          >
            {dismissLabel}
          </button>
        )}
      </div>
    </div>
  );
}
