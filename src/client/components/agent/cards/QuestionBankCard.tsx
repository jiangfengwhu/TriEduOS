import { ChevronDown, ChevronUp, Library, Sparkles } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../../i18n/context";
import { AgentCardActionBar } from "../AgentCardActionBar";
import type { SpecializedCardProps } from "./TimetableConflictPreviewCard";

interface QuestionBankRow {
  id?: string;
  subjectCode?: string;
  questionType?: string;
  difficulty?: string;
  prompt?: string;
  knowledgePoints?: string[];
  usageCount?: number;
  gradeLevel?: string;
}

function getDifficultyBadge(difficulty?: string, isEn = false): { label: string; cls: string } {
  switch ((difficulty ?? "").toLowerCase()) {
    case "easy":
      return {
        label: isEn ? "Easy" : "基础",
        cls: "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]",
      };
    case "hard":
      return {
        label: isEn ? "Hard" : "拔高",
        cls: "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
      };
    default:
      return {
        label: isEn ? "Medium" : "中等",
        cls: "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]",
      };
  }
}

export default function QuestionBankCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;

  const questions = Array.isArray(payload.questions)
    ? (payload.questions as QuestionBankRow[])
    : [];
  const totalCount =
    typeof payload.totalCount === "number" ? payload.totalCount : questions.length;
  const truncated = payload.truncated === true;

  const [showAll, setShowAll] = useState(false);
  const visibleQuestions = showAll ? questions : questions.slice(0, 5);

  return (
    <div
      data-testid="agent-card-question-bank"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Library className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" aria-hidden="true" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || (isEn ? "School Question Bank" : "校本题库检索结果")}
          </h4>
        </div>
        <span className="shrink-0 rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--role-soft-ink)]">
          {isEn ? `${totalCount} matched` : `共 ${totalCount} 题`}
        </span>
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {visibleQuestions.length > 0 ? (
        <div data-testid="agent-card-question-bank-list" className="mt-2.5 space-y-1.5">
          {visibleQuestions.map((q, idx) => {
            const diff = getDifficultyBadge(q.difficulty, isEn);
            const kps = Array.isArray(q.knowledgePoints) ? q.knowledgePoints : [];
            return (
              <div
                key={q.id || `qb-${idx}`}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-2.5 py-2 text-[11px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1">
                    {q.subjectCode && (
                      <span className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)]">
                        {q.subjectCode}
                      </span>
                    )}
                    {q.questionType && (
                      <span className="rounded-md bg-[var(--surface-card)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                        {q.questionType}
                      </span>
                    )}
                    <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${diff.cls}`}>
                      {diff.label}
                    </span>
                  </div>
                  {typeof q.usageCount === "number" && (
                    <span className="text-[10px] tabular-nums text-[var(--ink-muted)]">
                      {isEn ? `Used ${q.usageCount}x` : `已引用 ${q.usageCount} 次`}
                    </span>
                  )}
                </div>

                {q.prompt && (
                  <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--ink-primary)]">
                    {q.prompt}
                  </p>
                )}

                {kps.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {kps.slice(0, 4).map((kp, kIdx) => (
                      <span
                        key={`${kp}-${kIdx}`}
                        className="rounded-full bg-[var(--surface-card)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]"
                      >
                        {kp}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="mt-2 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-[11px] text-[var(--ink-muted)]">
          <Sparkles className="mr-1 inline h-3 w-3" aria-hidden="true" />
          {isEn ? "No matching questions found in school bank." : "当前筛选条件下暂无匹配的校本题库题目。"}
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
              <span>{isEn ? "Collapse list" : "收起题目"}</span>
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
            ? "Showing top matched questions; narrow filters or open Grading to browse all."
            : "已展示部分高匹配题目，可细化筛选或在作业发布页查看完整题库。"}
        </p>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
