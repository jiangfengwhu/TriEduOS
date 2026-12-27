import { AlertCircle, BookOpen, CalendarCheck2, TrendingUp, UserRound, Users } from "lucide-react";
import { useI18n } from "../../../i18n/context";
import { AgentCardActionBar } from "../AgentCardActionBar";
import type { SpecializedCardProps } from "./TimetableConflictPreviewCard";

interface RecentScoreItem {
  assignmentId?: string;
  titleZh?: string;
  score?: number | null;
  maxScore?: number | null;
  classAverage?: number | null;
  status?: string;
}

interface WeakNodeItem {
  id?: string;
  nameZh?: string;
  subjectZh?: string;
  pKnow?: number;
  masteryBand?: string;
}

interface MistakeItem {
  id?: string;
  subject?: string;
  knowledgePoint?: string;
  questionText?: string;
  masteryStatus?: string;
}

interface GuardianItem {
  parentId?: string;
  displayName?: string;
  relationship?: string;
}

interface AttendanceSummary {
  present?: number;
  late?: number;
  absent?: number;
  excused?: number;
}

export default function StudentProfile360Card({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;

  const studentName =
    typeof payload.studentName === "string" && payload.studentName.trim()
      ? payload.studentName.trim()
      : isEn
        ? "Student"
        : "学生";
  const className =
    typeof payload.className === "string" && payload.className.trim()
      ? payload.className.trim()
      : "";
  const attendance = (
    payload.attendance && typeof payload.attendance === "object" ? payload.attendance : {}
  ) as AttendanceSummary;
  const recentScores = Array.isArray(payload.recentScores)
    ? (payload.recentScores as RecentScoreItem[])
    : [];
  const weakNodes = Array.isArray(payload.weakNodes) ? (payload.weakNodes as WeakNodeItem[]) : [];
  const mistakes = Array.isArray(payload.mistakes) ? (payload.mistakes as MistakeItem[]) : [];
  const guardians = Array.isArray(payload.guardians) ? (payload.guardians as GuardianItem[]) : [];
  const truncated = payload.truncated === true;

  const present = Number(attendance.present ?? 0);
  const late = Number(attendance.late ?? 0);
  const absent = Number(attendance.absent ?? 0);
  const excused = Number(attendance.excused ?? 0);

  return (
    <div
      data-testid="agent-card-student-profile-360"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <UserRound className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" aria-hidden="true" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || (isEn ? `${studentName} · 360° Profile` : `${studentName} 360° 学情画像`)}
          </h4>
        </div>
        {className && (
          <span className="shrink-0 rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--role-soft-ink)]">
            {className}
          </span>
        )}
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {/* Attendance Summary Strip */}
      <div
        data-testid="agent-card-profile-attendance"
        className="mt-2 grid grid-cols-4 gap-1.5"
      >
        <div className="rounded-lg border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-1 text-center">
          <p className="text-[10px] text-[var(--tone-success-ink)]">{isEn ? "Present" : "出勤"}</p>
          <p className="text-xs font-bold tabular-nums text-[var(--tone-success-ink)]">{present}</p>
        </div>
        <div className="rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-1 text-center">
          <p className="text-[10px] text-[var(--tone-warning-ink)]">{isEn ? "Late" : "迟到"}</p>
          <p className="text-xs font-bold tabular-nums text-[var(--tone-warning-ink)]">{late}</p>
        </div>
        <div className="rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-1 text-center">
          <p className="text-[10px] text-[var(--tone-danger-ink)]">{isEn ? "Absent" : "缺勤"}</p>
          <p className="text-xs font-bold tabular-nums text-[var(--tone-danger-ink)]">{absent}</p>
        </div>
        <div className="rounded-lg border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2 py-1 text-center">
          <p className="text-[10px] text-[var(--tone-info-ink)]">{isEn ? "Excused" : "请假"}</p>
          <p className="text-xs font-bold tabular-nums text-[var(--tone-info-ink)]">{excused}</p>
        </div>
      </div>

      {/* Recent Scores */}
      {recentScores.length > 0 && (
        <div className="mt-2.5 space-y-1 border-t border-[var(--surface-border)] pt-2">
          <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--ink-muted)]">
            <TrendingUp className="h-3 w-3" aria-hidden="true" />
            <span>{isEn ? `Recent Scores (${recentScores.length})` : `近期作业成绩（${recentScores.length}）`}</span>
          </p>
          <div className="space-y-1">
            {recentScores.slice(0, 5).map((item, idx) => (
              <div
                key={item.assignmentId || `score-${idx}`}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px]"
              >
                <span className="min-w-0 flex-1 truncate font-medium text-[var(--ink-primary)]">
                  {item.titleZh || (isEn ? "Assignment" : "作业")}
                </span>
                <span className="shrink-0 font-semibold tabular-nums text-[var(--ink-primary)]">
                  {typeof item.score === "number" ? item.score : "—"}
                  {typeof item.maxScore === "number" ? ` / ${item.maxScore}` : ""}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Weak Knowledge Nodes */}
      {weakNodes.length > 0 && (
        <div className="mt-2.5 space-y-1 border-t border-[var(--surface-border)] pt-2">
          <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--ink-muted)]">
            <AlertCircle className="h-3 w-3" aria-hidden="true" />
            <span>{isEn ? `Weak Knowledge Points (${weakNodes.length})` : `待巩固知识点（${weakNodes.length}）`}</span>
          </p>
          <div className="flex flex-wrap gap-1.5">
            {weakNodes.slice(0, 6).map((node, idx) => {
              const pct =
                typeof node.pKnow === "number" ? Math.round(node.pKnow * 100) : null;
              return (
                <span
                  key={node.id || `weak-${idx}`}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-warning-ink)]"
                >
                  <span>{node.nameZh || node.id}</span>
                  {pct !== null && <span className="tabular-nums opacity-85">{pct}%</span>}
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Recent Mistakes */}
      {mistakes.length > 0 && (
        <div className="mt-2.5 space-y-1 border-t border-[var(--surface-border)] pt-2">
          <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--ink-muted)]">
            <BookOpen className="h-3 w-3" aria-hidden="true" />
            <span>{isEn ? `Recent Mistakes (${mistakes.length})` : `近期错题摘录（${mistakes.length}）`}</span>
          </p>
          <div className="space-y-1">
            {mistakes.slice(0, 3).map((m, idx) => (
              <div
                key={m.id || `mistake-${idx}`}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--ink-muted)]">
                  <span>{[m.subject, m.knowledgePoint].filter(Boolean).join(" · ")}</span>
                </div>
                {m.questionText && (
                  <p className="mt-0.5 line-clamp-2 text-[11px] text-[var(--ink-primary)]">
                    {m.questionText}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Guardians */}
      {guardians.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[var(--surface-border)] pt-2 text-[10px] text-[var(--ink-muted)]">
          <Users className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>{isEn ? "Guardians:" : "关联家长："}</span>
          {guardians.map((g, idx) => (
            <span
              key={g.parentId || `guardian-${idx}`}
              className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-[var(--ink-secondary)]"
            >
              {g.displayName || (isEn ? "Parent" : "家长")}
              {g.relationship ? `（${g.relationship}）` : ""}
            </span>
          ))}
        </div>
      )}

      {truncated && (
        <p className="mt-2 inline-flex items-center gap-1 text-[10px] text-[var(--ink-muted)]">
          <CalendarCheck2 className="h-3 w-3" aria-hidden="true" />
          <span>{isEn ? "Showing top records; open 360° profile for full details." : "已展示重点记录，可在成绩册 360° 画像中查看完整详情。"}</span>
        </p>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
