import { BookOpen, CheckCircle2, Sparkles } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../i18n/context";
import { Callout, IndexCard, Paper, Stamp } from "../looseleaf";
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
        <Callout tone="blue" className="text-sm">
          {t.parent.noLinkedChildren}
        </Callout>
      )}

      <Paper as="section" variant="plain" elevation="card" className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-[var(--role-primary)]" />
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              {t.parent.sampleWeeklyReportTitle}
            </h3>
            <Stamp tone="amber">{t.parent.sampleWeeklyReportBadge}</Stamp>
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
          <IndexCard
            ribbon="amber"
            ruled
            data-testid="parent-sample-weekly-report-card"
            className="mt-4 space-y-3 bg-[var(--parent-card-sub)] p-4"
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
            <Callout tone="green" className="text-xs leading-relaxed">
              {t.parent.sampleWeeklyReportNextStep}
            </Callout>
          </IndexCard>
        )}
      </Paper>
    </div>
  );
}
