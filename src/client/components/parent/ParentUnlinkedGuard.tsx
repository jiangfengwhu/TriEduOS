import { BookOpen, CheckCircle2, Sparkles } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../i18n/context";
import { ParentLinkChildCard } from "./ParentLinkChildCard";

export interface ParentUnlinkedGuardProps {
  onChildLinked?: (studentId: string) => Promise<void> | void;
}

export function ParentUnlinkedGuard({ onChildLinked }: ParentUnlinkedGuardProps) {
  const { t } = useI18n();
  const [showSampleReport, setShowSampleReport] = useState(false);

  return (
    <div className="space-y-4">
      {onChildLinked ? (
        <ParentLinkChildCard onChildLinked={onChildLinked} />
      ) : (
        <section className="rounded-2xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-5 text-sm text-[var(--tone-warning-ink)]">
          {t.parent.noLinkedChildren}
        </section>
      )}

      <section className="parent-editorial-card rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-[var(--role-primary)]" />
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              {t.parent.sampleWeeklyReportTitle}
            </h3>
            <span className="rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--role-soft-ink)]">
              {t.parent.sampleWeeklyReportBadge}
            </span>
          </div>
          <button
            type="button"
            data-testid="parent-sample-weekly-report-toggle"
            onClick={() => setShowSampleReport((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3.5 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>
              {showSampleReport
                ? t.parent.sampleWeeklyReportHideBtn
                : t.parent.sampleWeeklyReportToggleBtn}
            </span>
          </button>
        </div>

        {showSampleReport && (
          <div
            data-testid="parent-sample-weekly-report-card"
            className="mt-4 space-y-3 rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] p-4"
          >
            <p className="text-xs leading-relaxed text-[var(--ink-primary)]">
              {t.parent.sampleWeeklyReportSummary}
            </p>
            <ul className="space-y-2 text-xs text-[var(--ink-secondary)]">
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--tone-success-ink)]" />
                <span>{t.parent.sampleWeeklyReportHighlight1}</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--tone-success-ink)]" />
                <span>{t.parent.sampleWeeklyReportHighlight2}</span>
              </li>
            </ul>
            <div className="rounded-lg border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3 py-2 text-xs leading-relaxed text-[var(--tone-success-ink)]">
              {t.parent.sampleWeeklyReportNextStep}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
