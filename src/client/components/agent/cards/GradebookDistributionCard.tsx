import { BarChart3, ChevronDown, ChevronUp, UserRoundSearch } from "lucide-react";
import { useState } from "react";
import type { AgentResultCardAction } from "../../../../shared/types";
import { AgentCardActionBar } from "../AgentCardActionBar";
import type { SpecializedCardProps } from "./TimetableConflictPreviewCard";

interface ScoreBandItem {
  key: string;
  label: string;
  count: number;
  percent: number;
  tone?: string;
}

interface AtRiskStudentItem {
  studentId: string;
  displayName?: string;
  average?: number;
  trend?: string;
  action?: AgentResultCardAction;
}

function getBandBarStyle(tone?: string): { box: string; bar: string } {
  switch (tone) {
    case "success":
      return {
        box: "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]",
        bar: "bg-[var(--tone-success-ink)]",
      };
    case "info":
      return {
        box: "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]",
        bar: "bg-[var(--tone-info-ink)]",
      };
    case "warning":
      return {
        box: "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
        bar: "bg-[var(--tone-warning-ink)]",
      };
    case "danger":
      return {
        box: "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]",
        bar: "bg-[var(--tone-danger-ink)]",
      };
    default:
      return {
        box: "border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]",
        bar: "bg-[var(--role-primary)]",
      };
  }
}

export default function GradebookDistributionCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;
  const bands = Array.isArray(payload.bands) ? (payload.bands as ScoreBandItem[]) : [];
  const atRisk = Array.isArray(payload.atRiskStudents)
    ? (payload.atRiskStudents as AtRiskStudentItem[])
    : [];
  const avg = typeof payload.averagePercent === "number" ? payload.averagePercent : null;
  const passRate = typeof payload.passRatePercent === "number" ? payload.passRatePercent : null;
  const truncated = payload.truncated === true;
  const [showAllAtRisk, setShowAllAtRisk] = useState(false);
  const visibleAtRisk = showAllAtRisk ? atRisk : atRisk.slice(0, 5);

  return (
    <div
      data-testid="agent-card-gradebook-distribution"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <BarChart3 className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || "班级成绩分档分布"}
          </h4>
        </div>
        {avg !== null && (
          <span className="shrink-0 rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--role-soft-ink)]">
            均分 {avg}%{passRate !== null ? ` · 及格 ${passRate}%` : ""}
          </span>
        )}
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {bands.length > 0 && (
        <div data-testid="agent-card-score-bands" className="mt-2 space-y-1.5">
          {bands.map((band) => {
            const style = getBandBarStyle(band.tone);
            const width = Math.max(band.count > 0 ? 6 : 0, Math.min(100, band.percent));
            return (
              <div key={band.key} className={`rounded-lg border px-2 py-1.5 text-[11px] ${style.box}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{band.label}</span>
                  <span className="font-semibold tabular-nums">
                    {band.count} 人 ({band.percent}%)
                  </span>
                </div>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-card)]/70">
                  <div
                    className={`h-full rounded-full ${style.bar}`}
                    style={{ width: `${width}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {atRisk.length > 0 && (
        <div className="mt-2 space-y-1.5 border-t border-[var(--surface-border)] pt-2">
          <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--ink-muted)]">
            <UserRoundSearch className="h-3 w-3" aria-hidden="true" />
            <span>预警学生下钻 ({atRisk.length})</span>
          </p>
          <div className="space-y-1">
            {visibleAtRisk.map((stu) => (
              <div
                key={stu.studentId}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px]"
              >
                <div className="min-w-0 flex-1">
                  <span className="truncate font-semibold text-[var(--ink-primary)]">
                    {stu.displayName || stu.studentId}
                  </span>
                  {typeof stu.average === "number" && (
                    <span className="ml-1.5 text-[10px] font-medium tabular-nums text-[var(--tone-danger-ink)]">
                      {stu.average}%
                    </span>
                  )}
                </div>
                {stu.action && onAction && (
                  <button
                    type="button"
                    onClick={() => void onAction(stu.action!, card)}
                    className="shrink-0 rounded-md border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-info-ink)] transition hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    {stu.action.label}
                  </button>
                )}
              </div>
            ))}
          </div>
          {atRisk.length > 5 && (
            <button
              type="button"
              onClick={() => setShowAllAtRisk((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--role-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {showAllAtRisk ? (
                <>
                  <ChevronUp className="h-3 w-3" />
                  <span>收起部分预警学生</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-3 w-3" />
                  <span>展开全部 {atRisk.length} 名预警学生</span>
                </>
              )}
            </button>
          )}
        </div>
      )}

      {truncated && (
        <p className="mt-2 text-[10px] text-[var(--ink-muted)]">
          预警名单已按上限截断，可前往成绩册工作区查看完整班级名单。
        </p>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
