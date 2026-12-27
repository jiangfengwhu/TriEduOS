import { Award, Sparkles, Star } from "lucide-react";
import { useI18n } from "../../../i18n/context";
import { AgentCardActionBar } from "../AgentCardActionBar";
import type { SpecializedCardProps } from "./TimetableConflictPreviewCard";

interface BehaviorPraiseLog {
  id?: string;
  labelZh?: string;
  category?: string;
  delta?: number;
  teacherName?: string;
  className?: string;
  comment?: string;
  createdAt?: string;
}

export default function BehaviorPraiseCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;

  const logs = Array.isArray(payload.logs) ? (payload.logs as BehaviorPraiseLog[]) : [];
  const totalPoints =
    typeof payload.totalPoints === "number" ? payload.totalPoints : 0;
  const positiveCount =
    typeof payload.positiveCount === "number" ? payload.positiveCount : 0;
  const needsWorkCount =
    typeof payload.needsWorkCount === "number" ? payload.needsWorkCount : 0;
  const truncated = payload.truncated === true;

  return (
    <div
      data-testid="agent-card-behavior-praise"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Award className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" aria-hidden="true" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || (isEn ? "Classroom Praise & Growth" : "课堂表扬与成长点滴")}
          </h4>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--tone-success-ink)]">
          <Star className="h-2.5 w-2.5" aria-hidden="true" />
          <span>{isEn ? `${totalPoints} pts` : `成长积分 ${totalPoints}`}</span>
        </span>
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {/* Personal Growth Summary (No Rankings) */}
      <div className="mt-2 flex flex-wrap gap-1.5">
        <span className="rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-success-ink)]">
          {isEn ? `${positiveCount} praises` : `获得表扬 ${positiveCount} 次`}
        </span>
        {needsWorkCount > 0 && (
          <span className="rounded-full border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-info-ink)]">
            {isEn ? `${needsWorkCount} gentle reminders` : `课堂提醒 ${needsWorkCount} 次`}
          </span>
        )}
      </div>

      {logs.length > 0 ? (
        <div data-testid="agent-card-behavior-praise-list" className="mt-2.5 space-y-1.5">
          {logs.slice(0, 6).map((log, idx) => {
            const isPositive = (log.delta ?? 0) >= 0 && log.category !== "needs_work";
            return (
              <div
                key={log.id || `praise-${idx}`}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-2.5 py-2 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--ink-primary)]">
                    {log.labelZh || (isEn ? "Classroom Moment" : "课堂记录")}
                  </span>
                  <span
                    className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                      isPositive
                        ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                        : "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]"
                    }`}
                  >
                    {isPositive ? `+${Math.abs(log.delta ?? 1)}` : isEn ? "Reminder" : "温馨提示"}
                  </span>
                </div>
                {log.comment && (
                  <p className="mt-1 text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                    {log.comment}
                  </p>
                )}
                <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-[var(--ink-muted)]">
                  <span>
                    {[log.teacherName, log.className].filter(Boolean).join(" · ")}
                  </span>
                  {log.createdAt && <span className="tabular-nums">{log.createdAt.slice(0, 10)}</span>}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="mt-2 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-[11px] text-[var(--ink-muted)]">
          <Sparkles className="mr-1 inline h-3 w-3" aria-hidden="true" />
          {isEn ? "No classroom praise records yet." : "近期暂无新的课堂表扬记录，继续加油。"}
        </div>
      )}

      {truncated && (
        <p className="mt-2 text-[10px] text-[var(--ink-muted)]">
          {isEn ? "Showing most recent growth highlights." : "已展示近期成长亮点记录。"}
        </p>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
