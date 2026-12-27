import { BookOpenCheck, CalendarDays, HeartHandshake, Sparkles } from "lucide-react";
import { useI18n } from "../../../i18n/context";
import { AgentCardActionBar } from "../AgentCardActionBar";
import type { SpecializedCardProps } from "./TimetableConflictPreviewCard";

interface TodayClassSlot {
  subject?: string;
  periodLabel?: string;
  startTime?: string;
  endTime?: string;
  room?: string;
  className?: string;
}

interface ActionableAssignment {
  titleZh?: string;
  title?: string;
  subject?: string;
  dueAt?: string;
  status?: string;
}

interface WeakKnowledgeItem {
  nameZh?: string;
  knowledgePoint?: string;
  subjectZh?: string;
  subject?: string;
}

interface TutorSummary {
  windowDays?: number;
  recentSessionCount?: number;
  totalHintsUsed?: number;
}

export default function CompanionOverviewCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;

  const childName =
    typeof payload.childName === "string" && payload.childName.trim()
      ? payload.childName.trim()
      : isEn
        ? "Your Child"
        : "孩子";
  const attendanceRate =
    typeof payload.attendanceRate === "number" ? payload.attendanceRate : null;
  const enrolledCount =
    typeof payload.enrolledCount === "number" ? payload.enrolledCount : null;
  const todayTimetable = Array.isArray(payload.todayTimetable)
    ? (payload.todayTimetable as TodayClassSlot[])
    : [];
  const assignments = Array.isArray(payload.actionableAssignments)
    ? (payload.actionableAssignments as ActionableAssignment[])
    : [];
  const weakPoints = Array.isArray(payload.weakKnowledgePoints)
    ? (payload.weakKnowledgePoints as WeakKnowledgeItem[])
    : [];
  const tutorSummary = (
    payload.tutorSummary && typeof payload.tutorSummary === "object"
      ? payload.tutorSummary
      : null
  ) as TutorSummary | null;

  return (
    <div
      data-testid="agent-card-companion-overview"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <HeartHandshake className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" aria-hidden="true" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || (isEn ? `${childName}'s Learning Companion` : `${childName} 的伴学概览`)}
          </h4>
        </div>
        {attendanceRate !== null && (
          <span className="shrink-0 rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--tone-success-ink)]">
            {isEn ? `Attendance ${attendanceRate}%` : `近期出勤 ${attendanceRate}%`}
          </span>
        )}
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {/* Gentle Progress Highlights */}
      <div className="mt-2 grid grid-cols-3 gap-1.5">
        <div className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1.5 text-center">
          <p className="text-[10px] text-[var(--ink-muted)]">{isEn ? "Classes" : "在读班级"}</p>
          <p className="text-xs font-semibold tabular-nums text-[var(--ink-primary)]">
            {enrolledCount ?? "—"}
          </p>
        </div>
        <div className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1.5 text-center">
          <p className="text-[10px] text-[var(--ink-muted)]">{isEn ? "To-Do Tasks" : "待完成练习"}</p>
          <p className="text-xs font-semibold tabular-nums text-[var(--ink-primary)]">
            {assignments.length}
          </p>
        </div>
        <div className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1.5 text-center">
          <p className="text-[10px] text-[var(--ink-muted)]">{isEn ? "AI Study" : "近期答疑"}</p>
          <p className="text-xs font-semibold tabular-nums text-[var(--ink-primary)]">
            {typeof tutorSummary?.recentSessionCount === "number"
              ? isEn
                ? `${tutorSummary.recentSessionCount}x`
                : `${tutorSummary.recentSessionCount} 次`
              : "—"}
          </p>
        </div>
      </div>

      {/* Today's Schedule */}
      {todayTimetable.length > 0 && (
        <div className="mt-2.5 space-y-1 border-t border-[var(--surface-border)] pt-2">
          <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--ink-muted)]">
            <CalendarDays className="h-3 w-3" aria-hidden="true" />
            <span>{isEn ? "Today's Schedule" : "今日课程节奏"}</span>
          </p>
          <div className="flex flex-wrap gap-1.5">
            {todayTimetable.slice(0, 6).map((slot, idx) => (
              <span
                key={`slot-${idx}`}
                className="rounded-lg border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-info-ink)]"
              >
                {slot.startTime ? `${slot.startTime} ` : ""}
                {slot.subject || slot.className || (isEn ? "Class" : "课程")}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Actionable Assignments */}
      {assignments.length > 0 && (
        <div className="mt-2.5 space-y-1 border-t border-[var(--surface-border)] pt-2">
          <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--ink-muted)]">
            <BookOpenCheck className="h-3 w-3" aria-hidden="true" />
            <span>{isEn ? "Upcoming Practice" : "近期可陪伴完成的练习"}</span>
          </p>
          <div className="space-y-1">
            {assignments.slice(0, 4).map((asg, idx) => (
              <div
                key={`asg-${idx}`}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px]"
              >
                <span className="min-w-0 flex-1 truncate font-medium text-[var(--ink-primary)]">
                  {asg.titleZh || asg.title || (isEn ? "Practice" : "课后练习")}
                </span>
                {asg.dueAt && (
                  <span className="shrink-0 text-[10px] tabular-nums text-[var(--ink-muted)]">
                    {asg.dueAt.slice(0, 10)}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Gentle Focus Areas (Low-Anxiety Framing) */}
      {weakPoints.length > 0 && (
        <div className="mt-2.5 space-y-1 border-t border-[var(--surface-border)] pt-2">
          <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--ink-muted)]">
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            <span>{isEn ? "Gentle Practice Focus" : "近期可轻松巩固的小目标"}</span>
          </p>
          <div className="flex flex-wrap gap-1.5">
            {weakPoints.slice(0, 5).map((wp, idx) => (
              <span
                key={`wp-${idx}`}
                className="rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--role-soft-ink)]"
              >
                {wp.nameZh || wp.knowledgePoint || (isEn ? "Topic" : "知识点")}
              </span>
            ))}
          </div>
        </div>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
