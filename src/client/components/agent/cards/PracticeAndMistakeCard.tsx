import {
  BookOpenCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Loader2,
  PlusCircle,
  Sparkles,
  XCircle,
} from "lucide-react";
import { useState } from "react";
import type { AgentResultCardAction } from "../../../../shared/types";
import { RichContentRenderer } from "../../ui/RichContentRenderer";
import { AgentCardActionBar } from "../AgentCardActionBar";
import type { SpecializedCardProps } from "./TimetableConflictPreviewCard";

interface PracticeQuestionPayload {
  id: string;
  index?: number;
  prompt: string;
  type?: string;
  points?: number;
  options?: string[];
  hint?: string;
  referenceAnswer?: string;
  explanation?: string;
  addMistakeAction?: AgentResultCardAction;
}

interface MistakeReviewPayload {
  id: string;
  subject?: string;
  knowledgePoint?: string;
  questionText?: string;
  studentAnswer?: string;
  correctAnswer?: string;
  errorReason?: string;
  masteryStatus?: string;
  difficulty?: string;
  dueAt?: string;
  reps?: number;
  ratingActions?: AgentResultCardAction[];
}

function normalizeChoiceAnswer(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^([A-Da-d])(?:[\s.、:：)]|$)/);
  return match ? match[1].toUpperCase() : trimmed.toUpperCase();
}

function isOptionCorrect(option: string, referenceAnswer: string): boolean {
  const ref = referenceAnswer.trim();
  if (!ref) return false;
  if (option.trim().toLowerCase() === ref.toLowerCase()) return true;
  const optLetter = normalizeChoiceAnswer(option);
  const refLetter = normalizeChoiceAnswer(ref);
  return optLetter.length === 1 && refLetter.length === 1 && optLetter === refLetter;
}

export default function PracticeAndMistakeCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;
  const mode = typeof payload.mode === "string" ? payload.mode : "";
  const questions = Array.isArray(payload.questions)
    ? (payload.questions as PracticeQuestionPayload[])
    : [];
  const mistakes = Array.isArray(payload.mistakes)
    ? (payload.mistakes as MistakeReviewPayload[])
    : [];
  const truncated = payload.truncated === true;
  const legacyItems = Array.isArray(card.items) ? card.items : [];

  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>({});
  const [revealedHints, setRevealedHints] = useState<Record<string, boolean>>({});
  const [revealedAnswers, setRevealedAnswers] = useState<Record<string, boolean>>({});
  const [expandedMistakes, setExpandedMistakes] = useState<Record<string, boolean>>({});
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [completedIds, setCompletedIds] = useState<Record<string, string>>({});
  const [showAll, setShowAll] = useState(false);

  const isPracticeMode = mode === "practice" && questions.length > 0;
  const isMistakeMode = mode === "mistake_review" && mistakes.length > 0;

  async function runInlineAction(key: string, action: AgentResultCardAction, doneLabel: string) {
    if (!onAction || busyIds[key]) return;
    setBusyIds((prev) => ({ ...prev, [key]: true }));
    try {
      const res = await onAction(action, card);
      if (res?.ok !== false) {
        setCompletedIds((prev) => ({ ...prev, [key]: doneLabel }));
      }
    } finally {
      setBusyIds((prev) => ({ ...prev, [key]: false }));
    }
  }

  const badgeText = isPracticeMode
    ? `专项练习 · ${questions.length} 题`
    : isMistakeMode
      ? `间隔复习 · ${mistakes.length} 题`
      : card.cardType === "mistake_created"
        ? "已入错题本"
        : card.cardType === "mistake_review"
          ? "间隔复习"
          : "变式练习";

  const visibleQuestions = showAll ? questions : questions.slice(0, 5);
  const visibleMistakes = showAll ? mistakes : mistakes.slice(0, 5);

  return (
    <div
      data-testid="agent-card-practice-mistake"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <BookOpenCheck className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || "专项练题与错题巩固"}
          </h4>
        </div>
        <span className="shrink-0 rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-success-ink)]">
          {badgeText}
        </span>
      </div>

      {card.summary && (
        <div className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
          <RichContentRenderer content={card.summary} compact />
        </div>
      )}

      {/* Interactive Practice Mode */}
      {isPracticeMode && (
        <div className="mt-2 space-y-2 border-t border-[var(--surface-border)] pt-2">
          {visibleQuestions.map((q, idx) => {
            const qKey = q.id || `q-${idx}`;
            const chosen = selectedOptions[qKey];
            const options = Array.isArray(q.options) ? q.options : [];
            const refAns = (q.referenceAnswer ?? "").trim();
            const isCorrect = chosen ? isOptionCorrect(chosen, refAns) : null;
            const hintOpen = Boolean(revealedHints[qKey]);
            const answerOpen = Boolean(revealedAnswers[qKey]);
            const addKey = `add-${qKey}`;
            const addDone = completedIds[addKey];
            const addBusy = Boolean(busyIds[addKey]);

            return (
              <div
                key={qKey}
                data-testid={`practice-question-${qKey}`}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2.5 text-[11px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 break-words font-medium text-[var(--ink-primary)]">
                    <span className="mr-1 font-semibold text-[var(--role-primary)]">
                      {q.index ?? idx + 1}.
                    </span>
                    <RichContentRenderer content={q.prompt} compact />
                  </div>
                  {typeof q.points === "number" && q.points > 0 && (
                    <span className="shrink-0 rounded-full border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--tone-info-ink)]">
                      {q.points} 分
                    </span>
                  )}
                </div>

                {options.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {options.map((opt, optIdx) => {
                      const isSelected = chosen === opt;
                      const optIsRight = refAns ? isOptionCorrect(opt, refAns) : false;
                      let optClass =
                        "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-primary)] hover:border-[var(--role-primary)]";
                      if (chosen) {
                        if (isSelected && optIsRight) {
                          optClass =
                            "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)] font-medium";
                        } else if (isSelected && !optIsRight) {
                          optClass =
                            "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)] font-medium";
                        } else if (optIsRight) {
                          optClass =
                            "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)]/50 text-[var(--tone-success-ink)]";
                        }
                      }
                      return (
                        <button
                          key={`${qKey}-opt-${optIdx}`}
                          type="button"
                          onClick={() =>
                            setSelectedOptions((prev) => ({ ...prev, [qKey]: opt }))
                          }
                          className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${optClass}`}
                        >
                          <span className="min-w-0 flex-1 break-words">
                            <RichContentRenderer content={opt} compact />
                          </span>
                          {chosen && isSelected && optIsRight && (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          )}
                          {chosen && isSelected && !optIsRight && (
                            <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                    {chosen && refAns && (
                      <p
                        className={`mt-1 text-[10px] font-medium ${
                          isCorrect
                            ? "text-[var(--tone-success-ink)]"
                            : "text-[var(--tone-danger-ink)]"
                        }`}
                      >
                        {isCorrect ? "回答正确！继续保持。" : "思路还差一步，可以展开提示或解析再看看。"}
                      </p>
                    )}
                  </div>
                )}

                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {q.hint && (
                    <button
                      type="button"
                      onClick={() =>
                        setRevealedHints((prev) => ({ ...prev, [qKey]: !prev[qKey] }))
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      <HelpCircle className="h-3 w-3" aria-hidden="true" />
                      <span>{hintOpen ? "收起提示" : "查看提示"}</span>
                    </button>
                  )}
                  {(refAns || q.explanation) && (
                    <button
                      type="button"
                      onClick={() =>
                        setRevealedAnswers((prev) => ({ ...prev, [qKey]: !prev[qKey] }))
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      <Sparkles className="h-3 w-3" aria-hidden="true" />
                      <span>{answerOpen ? "收起解析" : "参考答案与解析"}</span>
                    </button>
                  )}
                  {q.addMistakeAction && onAction && (
                    <button
                      type="button"
                      disabled={addBusy || Boolean(addDone)}
                      onClick={() =>
                        void runInlineAction(addKey, q.addMistakeAction!, "已提交加入错题本")
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-warning-ink)] transition hover:opacity-90 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      {addBusy ? (
                        <Loader2
                          className="h-3 w-3 animate-spin motion-reduce:animate-none"
                          aria-hidden="true"
                        />
                      ) : (
                        <PlusCircle className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>{addDone || q.addMistakeAction.label}</span>
                    </button>
                  )}
                </div>

                {hintOpen && q.hint && (
                  <div className="mt-2 rounded-md border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] p-2 text-[11px] text-[var(--tone-info-ink)]">
                    <span className="font-semibold">思路提示：</span>
                    <RichContentRenderer content={q.hint} compact />
                  </div>
                )}

                {answerOpen && (refAns || q.explanation) && (
                  <div className="mt-2 space-y-1 rounded-md border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] p-2 text-[11px] text-[var(--tone-success-ink)]">
                    {refAns && (
                      <div>
                        <span className="font-semibold">参考答案：</span>
                        <RichContentRenderer content={refAns} compact />
                      </div>
                    )}
                    {q.explanation && (
                      <div>
                        <span className="font-semibold">解析：</span>
                        <RichContentRenderer content={q.explanation} compact />
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {questions.length > 5 && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--role-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {showAll ? (
                <>
                  <ChevronUp className="h-3 w-3" />
                  <span>收起多余题目</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-3 w-3" />
                  <span>展开全部 {questions.length} 道练习题</span>
                </>
              )}
            </button>
          )}
        </div>
      )}

      {/* Interactive Mistake Spaced-Review Mode */}
      {isMistakeMode && (
        <div className="mt-2 space-y-2 border-t border-[var(--surface-border)] pt-2">
          {visibleMistakes.map((m, idx) => {
            const mKey = m.id || `m-${idx}`;
            const isExpanded = Boolean(expandedMistakes[mKey]);
            const ratedLabel = completedIds[mKey];
            const isBusy = Boolean(busyIds[mKey]);
            const ratings = Array.isArray(m.ratingActions) ? m.ratingActions : [];

            return (
              <div
                key={mKey}
                data-testid={`mistake-review-item-${mKey}`}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2.5 text-[11px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {m.subject && (
                        <span className="rounded bg-[var(--role-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--role-soft-ink)]">
                          {m.subject}
                        </span>
                      )}
                      <span className="truncate font-semibold text-[var(--ink-primary)]">
                        {m.knowledgePoint || "待复习错题"}
                      </span>
                    </div>
                    {m.questionText && (
                      <div
                        className={`mt-1 text-[11px] text-[var(--ink-secondary)] ${
                          isExpanded ? "" : "line-clamp-2"
                        }`}
                      >
                        <RichContentRenderer content={m.questionText} compact />
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedMistakes((prev) => ({ ...prev, [mKey]: !prev[mKey] }))
                    }
                    className="shrink-0 rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    {isExpanded ? "收起" : "详情"}
                  </button>
                </div>

                {isExpanded && (
                  <div className="mt-2 space-y-1 border-t border-[var(--surface-border)] pt-1.5 text-[10px] text-[var(--ink-secondary)]">
                    {m.errorReason && (
                      <p>
                        <span className="font-semibold text-[var(--ink-primary)]">错因分析：</span>
                        {m.errorReason}
                      </p>
                    )}
                    {m.correctAnswer && (
                      <div>
                        <span className="font-semibold text-[var(--ink-primary)]">正确思路：</span>
                        <RichContentRenderer content={m.correctAnswer} compact />
                      </div>
                    )}
                    {typeof m.reps === "number" && (
                      <p className="text-[var(--ink-muted)]">已复习 {m.reps} 次</p>
                    )}
                  </div>
                )}

                {ratings.length > 0 && onAction && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[var(--surface-border)] pt-2">
                    <span className="text-[10px] text-[var(--ink-muted)]">本次记忆评分：</span>
                    {ratedLabel ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-success-ink)]">
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        <span>已提交：{ratedLabel}</span>
                      </span>
                    ) : (
                      ratings.map((act) => (
                        <button
                          key={act.id}
                          type="button"
                          disabled={isBusy}
                          onClick={() => void runInlineAction(mKey, act, act.label)}
                          className={`rounded-md border px-2 py-0.5 text-[10px] font-medium transition disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                            act.variant === "danger"
                              ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)] hover:opacity-85"
                              : act.variant === "primary"
                                ? "border-[var(--role-primary)] bg-[var(--role-primary)] text-white hover:opacity-90"
                                : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                          }`}
                        >
                          {act.label}
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {mistakes.length > 5 && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--role-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {showAll ? (
                <>
                  <ChevronUp className="h-3 w-3" />
                  <span>收起部分错题</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-3 w-3" />
                  <span>展开全部 {mistakes.length} 道待复习错题</span>
                </>
              )}
            </button>
          )}
        </div>
      )}

      {/* Legacy Items Fallback */}
      {!isPracticeMode && !isMistakeMode && legacyItems.length > 0 && (
        <ul className="mt-2 space-y-1.5 border-t border-[var(--surface-border)] pt-2">
          {legacyItems.slice(0, 5).map((item, idx) => {
            const obj =
              typeof item === "object" && item !== null ? (item as Record<string, unknown>) : null;
            const itemTitle = obj ? String(obj.title ?? obj.label ?? "") : String(item);
            const subtitle = obj && typeof obj.subtitle === "string" ? obj.subtitle : "";
            const badge = obj && typeof obj.badge === "string" ? obj.badge : "";
            return (
              <li
                key={String(obj?.id ?? idx)}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-[11px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 break-words font-medium text-[var(--ink-primary)]">
                    <RichContentRenderer content={itemTitle} compact />
                  </div>
                  {badge && (
                    <span className="shrink-0 rounded-full border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-info-ink)]">
                      {badge}
                    </span>
                  )}
                </div>
                {subtitle && (
                  <p className="mt-0.5 break-words text-[10px] text-[var(--ink-muted)]">
                    {subtitle}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {truncated && (
        <p className="mt-2 text-[10px] text-[var(--ink-muted)]">
          仅展示部分精选条目，可前往错题与练习中心查看完整列表。
        </p>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
