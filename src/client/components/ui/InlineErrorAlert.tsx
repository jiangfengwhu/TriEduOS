import { AlertTriangle, Check, Copy, KeyRound, RefreshCw } from "lucide-react";
import { useState } from "react";
import { openAISettingsModal } from "../../lib/errors";
import { UiInkFrame } from "../../lib/ink/react/ui-ink-frame";
import type { UiFrameParams } from "../../lib/ink/recipes/ui-frame-ink";
import { buildSanitizedDiagnosticSummary } from "./ErrorBoundary";

const ERROR_ALERT_INK_PARAMS: UiFrameParams = { corner: 10, tone: "danger", subtle: true };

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
      className={`relative flex flex-wrap items-center justify-between gap-3 rounded-[var(--ll-radius-paper)] border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-4 py-3 compact:px-3 compact:py-2 calm:px-5 calm:py-4 text-sm text-[var(--tone-danger-ink)] shadow-[var(--ll-shadow-card)] ${className}`}
    >
      <UiInkFrame params={ERROR_ALERT_INK_PARAMS} kind="inline-error" overlay />
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--tone-danger-ink)]" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="min-w-0 break-words">{message}</p>
          {trimmedRequestId && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs opacity-90">
              <span className="font-medium">{traceLabel}:</span>
              <code
                data-testid="inline-error-request-id"
                className="rounded-md border border-[var(--tone-danger-border)] bg-[var(--ll-paper-elevated)] px-1.5 py-0.5 font-mono text-xs text-[var(--ll-ink)]"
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
            className="ll-pressable k12-btn-primary inline-flex items-center gap-1.5 rounded-[var(--ll-radius-control)] px-3 py-1.5 text-xs font-semibold text-white shadow-[var(--ll-shadow-hair)] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] cursor-pointer"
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
            className="ll-pressable inline-flex items-center gap-1.5 rounded-[var(--ll-radius-control)] border border-[var(--tone-danger-border)] bg-[var(--ll-paper-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--ll-ink)] shadow-[var(--ll-shadow-hair)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] cursor-pointer"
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
            className="ll-pressable inline-flex items-center gap-1.5 rounded-[var(--ll-radius-control)] border border-[var(--tone-danger-border)] bg-[var(--badge-unread-bg)] px-3 py-1.5 text-xs font-semibold text-white shadow-[var(--ll-shadow-hair)] transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{retryLabel}</span>
          </button>
        )}
        {onDismiss && dismissLabel && (
          <button
            type="button"
            onClick={onDismiss}
            className="ll-pressable rounded-[var(--ll-radius-control)] border border-[var(--tone-danger-border)] bg-[var(--ll-paper-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--tone-danger-ink)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] cursor-pointer"
          >
            {dismissLabel}
          </button>
        )}
      </div>
    </div>
  );
}
