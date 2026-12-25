import { RotateCcw, Sparkles, X } from "lucide-react";
import type { WorkspaceDraftAppliedMeta } from "../../agent/useWorkspaceDraftConsumer";
import { useI18n } from "../../i18n/context";

interface AiPrefillBannerProps {
  appliedDraft: WorkspaceDraftAppliedMeta | null;
  canUndo?: boolean;
  onUndo?: () => void;
  onDismiss: () => void;
  className?: string;
}

/**
 * Reusable "Prefilled by AI" notice bar rendered inside business forms
 * when a workspace draft is delivered from the Global Agent Drawer or HITL card.
 * Includes one-click undo/clear and reminds the user to review before submitting.
 */
export function AiPrefillBanner({
  appliedDraft,
  canUndo = false,
  onUndo,
  onDismiss,
  className = "",
}: AiPrefillBannerProps) {
  const { locale } = useI18n();
  if (!appliedDraft) return null;
  const isEn = locale === "en";

  return (
    <div
      role="status"
      data-testid={`ai-prefill-banner-${appliedDraft.formKey}`}
      className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3.5 py-2.5 text-xs text-[var(--role-soft-ink)] ${className}`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" aria-hidden="true" />
        <span className="font-medium">
          {isEn
            ? `Prefilled by AI (${appliedDraft.label || appliedDraft.formKey}) — please review before submitting.`
            : `由 AI 预填（${appliedDraft.label || appliedDraft.formKey}）— 请人工复核后再正式提交。`}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {canUndo && onUndo && (
          <button
            type="button"
            data-testid={`ai-prefill-undo-${appliedDraft.formKey}`}
            onClick={onUndo}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ink-primary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>{isEn ? "Undo / Clear" : "一键撤销清空"}</span>
          </button>
        )}
        <button
          type="button"
          data-testid={`ai-prefill-dismiss-${appliedDraft.formKey}`}
          onClick={onDismiss}
          aria-label={isEn ? "Dismiss notice" : "关闭提示"}
          className="rounded-lg p-1 text-[var(--role-soft-ink)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
