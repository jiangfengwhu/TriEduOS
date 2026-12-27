import { CalendarClock, CheckCircle2, Clock } from "lucide-react";
import { useI18n } from "../../../i18n/context";
import { AgentCardActionBar } from "../AgentCardActionBar";
import type { SpecializedCardProps } from "./TimetableConflictPreviewCard";

interface TimetableOverrideRow {
  id?: string;
  classId?: string;
  className?: string;
  overrideDate?: string;
  overrideType?: string;
  typeLabel?: string;
  periodLabel?: string;
  startTime?: string;
  endTime?: string;
  subject?: string;
  teacherName?: string;
  room?: string;
  reason?: string;
}

function getOverrideStyle(type?: string, typeLabel?: string, isEn = false): { label: string; cls: string } {
  const lower = (type ?? "").toLowerCase();
  if (lower === "cancel" || lower === "cancelled") {
    return {
      label: isEn ? "Cancelled" : typeLabel || "临时停课",
      cls: "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
    };
  }
  if (lower === "substitute") {
    return {
      label: isEn ? "Substitute" : typeLabel || "临时代课",
      cls: "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]",
    };
  }
  return {
    label: isEn ? "Rescheduled" : typeLabel || "临时调课",
    cls: "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]",
  };
}

export default function TimetableOverridesCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;

  const overrides = Array.isArray(payload.overrides)
    ? (payload.overrides as TimetableOverrideRow[])
    : [];
  const fromDate = typeof payload.fromDate === "string" ? payload.fromDate : "";
  const toDate = typeof payload.toDate === "string" ? payload.toDate : "";
  const totalCount =
    typeof payload.totalCount === "number" ? payload.totalCount : overrides.length;
  const truncated = payload.truncated === true;

  return (
    <div
      data-testid="agent-card-timetable-overrides"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <CalendarClock className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" aria-hidden="true" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || (isEn ? "Temporary Schedule Changes" : "本周临时调代课提醒")}
          </h4>
        </div>
        {(fromDate || toDate) && (
          <span className="shrink-0 rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] font-medium tabular-nums text-[var(--ink-secondary)]">
            {fromDate} ~ {toDate}
          </span>
        )}
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {overrides.length > 0 ? (
        <div data-testid="agent-card-timetable-overrides-list" className="mt-2.5 space-y-1.5">
          {overrides.slice(0, 8).map((ov, idx) => {
            const badge = getOverrideStyle(ov.overrideType, ov.typeLabel, isEn);
            const timeSlot = [ov.periodLabel, ov.startTime && ov.endTime ? `${ov.startTime}-${ov.endTime}` : ov.startTime]
              .filter(Boolean)
              .join(" ");
            return (
              <div
                key={ov.id || `ov-${idx}`}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-2.5 py-2 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {ov.overrideDate && (
                      <span className="shrink-0 font-semibold tabular-nums text-[var(--ink-primary)]">
                        {ov.overrideDate}
                      </span>
                    )}
                    <span className="truncate font-medium text-[var(--ink-primary)]">
                      {ov.subject || ov.className || (isEn ? "Class" : "课程")}
                    </span>
                  </div>
                  <span className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                    {badge.label}
                  </span>
                </div>

                {(timeSlot || ov.teacherName || ov.room) && (
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--ink-secondary)]">
                    {timeSlot && (
                      <span className="inline-flex items-center gap-0.5 tabular-nums">
                        <Clock className="h-2.5 w-2.5" aria-hidden="true" />
                        {timeSlot}
                      </span>
                    )}
                    {ov.teacherName && <span>{ov.teacherName}</span>}
                    {ov.room && <span>{ov.room}</span>}
                  </p>
                )}

                {ov.reason && (
                  <p className="mt-1 text-[10px] text-[var(--ink-muted)]">{ov.reason}</p>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2.5 py-2 text-[11px] text-[var(--tone-success-ink)]">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            {totalCount === 0
              ? isEn
                ? "No temporary timetable changes in this period. Regular schedule applies."
                : "该时间段内暂无临时调课、代课或停课安排，按常规课表上课即可。"
              : isEn
                ? `${totalCount} schedule updates recorded.`
                : `共有 ${totalCount} 条临时课表调整记录。`}
          </span>
        </div>
      )}

      {truncated && (
        <p className="mt-2 text-[10px] text-[var(--ink-muted)]">
          {isEn ? "Showing upcoming schedule changes." : "已展示近期主要临时调代课记录。"}
        </p>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
