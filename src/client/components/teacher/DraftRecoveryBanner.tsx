import { Clock, RotateCcw, Trash2 } from "lucide-react";
import { useI18n } from "../../i18n/context";
import { formatLocalDateTime } from "../../lib/datetime";

interface DraftRecoveryBannerProps {
  savedAt: string;
  onRestore: () => void;
  onDiscard: () => void;
  testIdPrefix?: string;
}

export function DraftRecoveryBanner({
  savedAt,
  onRestore,
  onDiscard,
  testIdPrefix = "teacher-draft-recovery",
}: DraftRecoveryBannerProps) {
  const { locale, t } = useI18n();
  const formattedTime = formatLocalDateTime(savedAt, locale);

  return (
    <div
      role="status"
      data-testid={`${testIdPrefix}-banner`}
      className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-amber-950 dark:border-amber-700/70 dark:bg-amber-950/50 dark:text-amber-100"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Clock className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-xs font-semibold leading-snug">{t.draftGuard.foundBannerTitle}</p>
          <p className="text-[11px] text-amber-800 dark:text-amber-200">
            {t.draftGuard.foundBannerDesc.replace("{time}", formattedTime)}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          data-testid={`${testIdPrefix}-restore-btn`}
          onClick={onRestore}
          className="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 focus-visible:ring-offset-1 dark:bg-amber-600 dark:hover:bg-amber-500"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.draftGuard.restoreBtn}</span>
        </button>
        <button
          type="button"
          data-testid={`${testIdPrefix}-discard-btn`}
          onClick={onDiscard}
          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/80 bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-semibold text-amber-950 transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 dark:border-amber-700 dark:bg-amber-900/50 dark:text-amber-100 dark:hover:bg-amber-900"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.draftGuard.discardBtn}</span>
        </button>
      </div>
    </div>
  );
}
