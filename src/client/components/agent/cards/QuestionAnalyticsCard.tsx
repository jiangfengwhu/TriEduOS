import { AlertTriangle, BarChart2, ChevronDown, ChevronUp, Tag } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../../i18n/context";
import { AgentCardActionBar } from "../AgentCardActionBar";
import type { SpecializedCardProps } from "./TimetableConflictPreviewCard";

interface QuestionAnalyticsRow {
  questionId?: string;
  index?: number;
  type?: string;
  prompt?: string;
  scoreRate?: number;
  lowScoreRate?: number;
  answeredCount?: number;
  totalSubmissions?: number;
  mostConfusingDistractor?: string;
  subjectiveErrorSummary?: string[];
}

function getScoreRateTone(rate?: number): { badge: string; bar: string } {
  if (typeof rate !== "number") {
    return {
      badge: "border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]",
      bar: "bg-[var(--role-primary)]",
    };
  }
  if (rate >= 80) {
    return {
      badge: "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]",
      bar: "bg-[var(--tone-success-ink)]",
    };
  }
  if (rate >= 60) {
    return {
      badge: "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
      bar: "bg-[var(--tone-warning-ink)]",
    };
  }
  return {
    badge: "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]",
    bar: "bg-[var(--tone-danger-ink)]",
  };
}

export default function QuestionAnalyticsCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;

  const questions = Array.isArray(payload.questions)
    ? (payload.questions as QuestionAnalyticsRow[])
    : [];
  const knowledgePoints = Array.isArray(payload.knowledgePoints)
    ? (payload.knowledgePoints as string[])
    : [];
  const totalSubmissions =
    typeof payload.totalSubmissions === "number" ? payload.totalSubmissions : null;
  const lowScoreCount =
    typeof payload.lowScoreCount === "number" ? payload.lowScoreCount : 0;
  const truncated = payload.truncated === true;

  const [showAll, setShowAll] = useState(false);
  const visibleQuestions = showAll ? questions : questions.slice(0, 5);

  return (
    <div
      data-testid="agent-card-question-analytics"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <BarChart2 className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" aria-hidden="true" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || (isEn ? "Question Analytics" : "逐题作答诊断")}
          </h4>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {totalSubmissions !== null && (
            <span className="rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--role-soft-ink)]">
              {isEn ? `${totalSubmissions} subs` : `${totalSubmissions} 份提交`}
            </span>
          )}
          {lowScoreCount > 0 && (
            <span className="inline-flex items-center gap-0.5 rounded-full border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--tone-danger-ink)]">
              <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
              <span>{isEn ? `${lowScoreCount} weak` : `${lowScoreCount} 题薄弱`}</span>
            </span>
          )}
        </div>
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {knowledgePoints.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          <Tag className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          {knowledgePoints.slice(0, 6).map((kp, idx) => (
            <span
              key={`${kp}-${idx}`}
              className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] text-[var(--ink-secondary)]"
            >
              {kp}
            </span>
          ))}
        </div>
      )}

      {visibleQuestions.length > 0 && (
        <div data-testid="agent-card-question-analytics-list" className="mt-2.5 space-y-1.5">
          {visibleQuestions.map((q, idx) => {
            const tone = getScoreRateTone(q.scoreRate);
            const width =
              typeof q.scoreRate === "number" ? Math.max(4, Math.min(100, q.scoreRate)) : 0;
            return (
              <div
                key={q.questionId || `qa-${idx}`}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-2.5 py-2 text-[11px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 flex-1 font-medium text-[var(--ink-primary)]">
                    <span className="mr-1 font-semibold text-[var(--role-primary)]">
                      {isEn ? `Q${q.index ?? idx + 1}` : `第 ${q.index ?? idx + 1} 题`}
                    </span>
                    <span>{q.prompt || ""}</span>
                  </p>
                  {typeof q.scoreRate === "number" && (
                    <span
                      className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${tone.badge}`}
                    >
                      {q.scoreRate}%
                    </span>
                  )}
                </div>
                {typeof q.scoreRate === "number" && (
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-card)]">
                    <div className={`h-full rounded-full ${tone.bar}`} style={{ width: `${width}%` }} />
                  </div>
                )}
                {q.mostConfusingDistractor && (
                  <p className="mt-1 text-[10px] text-[var(--tone-warning-ink)]">
                    {isEn
                      ? `Top distractor: ${q.mostConfusingDistractor}`
                      : `高频干扰项：${q.mostConfusingDistractor}`}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {questions.length > 5 && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--role-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
        >
          {showAll ? (
            <>
              <ChevronUp className="h-3 w-3" aria-hidden="true" />
              <span>{isEn ? "Collapse questions" : "收起题目列表"}</span>
            </>
          ) : (
            <>
              <ChevronDown className="h-3 w-3" aria-hidden="true" />
              <span>
                {isEn
                  ? `Show all ${questions.length} questions`
                  : `展开全部 ${questions.length} 道题`}
              </span>
            </>
          )}
        </button>
      )}

      {truncated && (
        <p className="mt-2 text-[10px] text-[var(--ink-muted)]">
          {isEn
            ? "Showing top questions; open Grading panel for full breakdown."
            : "已展示重点题目诊断，完整统计可在作业批改页查看。"}
        </p>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
