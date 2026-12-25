import { AlertTriangle, Calendar, CheckCircle2, ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import type { AgentResultCard } from "../../../../shared/types";
import { AgentCardActionBar, type CardActionHandler } from "../AgentCardActionBar";

interface TimetableSlotPreview {
  id?: string;
  dayOfWeek?: string;
  startTime?: string;
  endTime?: string;
  subject?: string;
  teacherName?: string;
  room?: string;
  hasConflict?: boolean;
}

interface TimetableDayGroup {
  dayOfWeek: string;
  slots: TimetableSlotPreview[];
}

interface TimetableConflictEntry {
  type?: string;
  dayOfWeek?: string;
  startTime?: string;
  endTime?: string;
  entityLabel?: string;
  conflictingSubject?: string;
  message?: string;
}

export interface SpecializedCardProps {
  card: AgentResultCard;
  onAction?: CardActionHandler;
  onFollowUp?: (prompt: string) => Promise<void> | void;
}

const DAY_LABELS: Record<string, string> = {
  Mon: "周一",
  Tue: "周二",
  Wed: "周三",
  Thu: "周四",
  Fri: "周五",
  Sat: "周六",
  Sun: "周日",
};

const CONFLICT_TYPE_LABELS: Record<string, string> = {
  class: "班级冲突",
  teacher: "教师冲突",
  room: "教室冲突",
};

export default function TimetableConflictPreviewCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;
  const conflictCount = typeof payload.conflictCount === "number" ? payload.conflictCount : 0;
  const days = Array.isArray(payload.days) ? (payload.days as TimetableDayGroup[]) : [];
  const conflictsByType =
    payload.conflictsByType && typeof payload.conflictsByType === "object"
      ? (payload.conflictsByType as Record<string, TimetableConflictEntry[]>)
      : {};

  const flatConflicts = Object.entries(conflictsByType).flatMap(([type, list]) =>
    Array.isArray(list) ? list.map((item) => ({ ...item, type: item.type || type })) : [],
  );
  const truncated = payload.truncated === true;
  const [showAllConflicts, setShowAllConflicts] = useState(false);
  const [showAllDays, setShowAllDays] = useState(false);
  const visibleConflicts = showAllConflicts ? flatConflicts : flatConflicts.slice(0, 4);
  const visibleDays = showAllDays ? days : days.slice(0, 5);

  return (
    <div
      data-testid="agent-card-timetable-conflict"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Calendar className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || "课表冲突预览"}
          </h4>
        </div>
        <span
          className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
            conflictCount > 0
              ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
              : "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
          }`}
        >
          {conflictCount > 0 ? (
            <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
          )}
          <span>{conflictCount > 0 ? `${conflictCount} 处冲突` : "无冲突"}</span>
        </span>
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {flatConflicts.length > 0 && (
        <div className="mt-2 space-y-1 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] p-2">
          <p className="text-[11px] font-semibold text-[var(--tone-danger-ink)]">冲突明细</p>
          {visibleConflicts.map((c, idx) => (
            <div
              key={`${c.type}-${c.dayOfWeek}-${idx}`}
              className="flex items-start justify-between gap-2 text-[11px] text-[var(--tone-danger-ink)]"
            >
              <span className="min-w-0 flex-1 break-words">
                [{CONFLICT_TYPE_LABELS[c.type ?? ""] || c.type}]{" "}
                {DAY_LABELS[c.dayOfWeek ?? ""] || c.dayOfWeek} {c.startTime}-{c.endTime}{" "}
                {c.entityLabel || c.conflictingSubject || ""}
              </span>
            </div>
          ))}
          {flatConflicts.length > 4 && (
            <button
              type="button"
              onClick={() => setShowAllConflicts((v) => !v)}
              className="inline-flex items-center gap-1 pt-0.5 text-[10px] font-semibold text-[var(--tone-danger-ink)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {showAllConflicts ? (
                <>
                  <ChevronUp className="h-3 w-3" />
                  <span>收起冲突明细</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-3 w-3" />
                  <span>展开全部 {flatConflicts.length} 条冲突</span>
                </>
              )}
            </button>
          )}
        </div>
      )}

      {days.length > 0 && (
        <div className="mt-2 space-y-1.5 border-t border-[var(--surface-border)] pt-2">
          {visibleDays.map((group) => (
            <div key={group.dayOfWeek} className="space-y-1">
              <p className="text-[10px] font-semibold text-[var(--ink-muted)]">
                {DAY_LABELS[group.dayOfWeek] || group.dayOfWeek}
              </p>
              <div className="space-y-1">
                {(group.slots ?? []).slice(0, showAllDays ? undefined : 4).map((slot, sIdx) => (
                  <div
                    key={slot.id || `${group.dayOfWeek}-${sIdx}`}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-2 py-1 text-[11px] ${
                      slot.hasConflict
                        ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                        : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-primary)]"
                    }`}
                  >
                    <span className="min-w-0 truncate font-medium">
                      {slot.startTime}-{slot.endTime} {slot.subject}
                    </span>
                    <span className="shrink-0 text-[10px] text-[var(--ink-muted)]">
                      {[slot.teacherName, slot.room].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {(days.length > 5 || days.some((d) => (d.slots ?? []).length > 4)) && (
            <button
              type="button"
              onClick={() => setShowAllDays((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--role-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {showAllDays ? (
                <>
                  <ChevronUp className="h-3 w-3" />
                  <span>收起完整课表</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-3 w-3" />
                  <span>展开全部节次</span>
                </>
              )}
            </button>
          )}
        </div>
      )}

      {truncated && (
        <p className="mt-2 text-[10px] text-[var(--ink-muted)]">
          课表数据已按上限截断，可前往课表管理页查看完整周视图。
        </p>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
