import { AlertTriangle, RefreshCw } from "lucide-react";

interface InlineErrorAlertProps {
  message: string;
  retryLabel?: string;
  onRetry?: () => void;
  onDismiss?: () => void;
  dismissLabel?: string;
  className?: string;
}

export function InlineErrorAlert({
  message,
  retryLabel,
  onRetry,
  onDismiss,
  dismissLabel,
  className = "",
}: InlineErrorAlertProps) {
  return (
    <div
      role="alert"
      className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-sm text-rose-800 ${className}`}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
        <p className="min-w-0 break-words">{message}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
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
            className="rounded-xl border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-100"
          >
            {dismissLabel}
          </button>
        )}
      </div>
    </div>
  );
}
