import { AlertTriangle, CheckCircle2, Layers, X } from "lucide-react";
import { useEffect, useId, useMemo, useState, type SubmitEvent } from "react";
import type {
  GradebookAssignmentSummary,
  GradebookBatchColumnMode,
  GradebookStudentRow,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { batchGradeAssignmentColumnApi } from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { Dialog } from "../ui/Dialog";

interface GradebookBatchColumnModalProps {
  open: boolean;
  classId: string;
  assignment: GradebookAssignmentSummary | null;
  mode: GradebookBatchColumnMode | null;
  students: GradebookStudentRow[];
  onClose: () => void;
  onCompleted: () => Promise<void> | void;
}

export function GradebookBatchColumnModal({
  open,
  classId,
  assignment,
  mode,
  students,
  onClose,
  onCompleted,
}: GradebookBatchColumnModalProps) {
  const { t, pick, locale } = useI18n();
  const isEn = locale === "en";
  const titleId = useId();

  const [defaultScore, setDefaultScore] = useState("");
  const [gradeNote, setGradeNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !assignment || !mode) return;
    setDefaultScore(mode === "fill_default" ? String(assignment.maxScore) : "0");
    setGradeNote("");
    setError(null);
  }, [open, assignment, mode]);

  const impact = useMemo(() => {
    if (!assignment || !mode) {
      return { affected: 0, skippedExcused: 0, skippedGraded: 0, skippedSubmitted: 0 };
    }
    let affected = 0;
    let skippedExcused = 0;
    let skippedGraded = 0;
    let skippedSubmitted = 0;
    for (const st of students) {
      const cell = st.scores[assignment.id];
      if (cell?.status === "not_assigned") continue;
      if (cell?.status === "excused") {
        skippedExcused++;
        continue;
      }
      if (cell?.status === "graded" || (cell?.score !== null && cell?.score !== undefined)) {
        skippedGraded++;
        continue;
      }
      if (cell?.status === "submitted" || cell?.status === "late") {
        skippedSubmitted++;
        continue;
      }
      affected++;
    }
    return { affected, skippedExcused, skippedGraded, skippedSubmitted };
  }, [assignment, mode, students]);

  if (!assignment || !mode) return null;

  const modeTitle =
    mode === "fill_default"
      ? isEn
        ? "Fill Blank Cells with Default Score"
        : "空白格批量设默认分"
      : mode === "zero_missing_overdue"
        ? isEn
          ? "Assign 0 to Missing / Overdue"
          : "逾期未交统一记 0 分"
        : isEn
          ? "Batch Mark Missing as Excused (EX)"
          : "空白格批量设为免评 (EX)";

  const modeHint =
    mode === "fill_default"
      ? isEn
        ? "Applies the default score only to blank/pending cells. Graded, submitted, and excused (EX) cells are automatically protected."
        : "仅对当前空白/未交单元格写入默认分，已批改、已提交与已免评（EX）单元格将自动跳过不被覆盖。"
      : mode === "zero_missing_overdue"
        ? isEn
          ? "Sets score to 0 for students who have not submitted. Graded, submitted, and excused (EX) students are preserved."
          : "将当前未提交学生统一记为 0 分，已批改、已提交与已免评（EX）学生不受影响。"
        : isEn
          ? "Marks blank/pending cells as Excused (EX) and excludes them from completion and average denominators."
          : "将当前空白/未交单元格批量标记为免评（EX），系统将自动将其排除出完成率与均分分母。";

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!assignment || !mode) return;
    let parsedScore: number | undefined;
    if (mode === "fill_default") {
      const n = Number(defaultScore);
      if (defaultScore.trim() === "" || Number.isNaN(n) || n < 0 || n > assignment.maxScore) {
        setError(t.errors.INVALID_SCORE);
        return;
      }
      parsedScore = n;
    }
    setSubmitting(true);
    setError(null);
    try {
      await batchGradeAssignmentColumnApi(classId, assignment.id, {
        mode,
        ...(parsedScore !== undefined ? { score: parsedScore } : {}),
        ...(gradeNote.trim() ? { gradeNote: gradeNote.trim() } : {}),
        overwriteGraded: false,
        overwriteExcused: false,
        notify: false,
      });
      await onCompleted();
      onClose();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId} maxWidthClassName="max-w-md">
      <div className="p-5">
        <div className="flex items-start justify-between gap-2 border-b border-[var(--surface-border)] pb-3">
          <div className="flex items-start gap-2">
            <div className="mt-0.5 rounded-lg bg-[var(--role-soft)] p-1.5 text-[var(--role-soft-ink)]">
              <Layers className="h-4 w-4" />
            </div>
            <div>
              <h3 id={titleId} className="text-sm font-bold text-[var(--ink-primary)]">
                {modeTitle}
              </h3>
              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                {pick(assignment.titleZh, assignment.titleEn)} (/{assignment.maxScore})
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label={t.common.closeDialog}
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
          <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">{modeHint}</p>

          <div
            data-testid="batch-column-impact-summary"
            className="grid grid-cols-3 gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3 text-center"
          >
            <div>
              <div className="text-lg font-bold text-[var(--role-soft-ink)] tabular-nums">
                {impact.affected}
              </div>
              <div className="text-[11px] text-[var(--ink-muted)]">
                {isEn ? "Will Update" : "本次受影响人数"}
              </div>
            </div>
            <div>
              <div className="text-lg font-bold text-[var(--ink-primary)] tabular-nums">
                {impact.skippedGraded + impact.skippedSubmitted}
              </div>
              <div className="text-[11px] text-[var(--ink-muted)]">
                {isEn ? "Protected Graded" : "保护已交/已批"}
              </div>
            </div>
            <div>
              <div className="text-lg font-bold text-[var(--ink-primary)] tabular-nums">
                {impact.skippedExcused}
              </div>
              <div className="text-[11px] text-[var(--ink-muted)]">
                {isEn ? "Protected EX" : "跳过已免评"}
              </div>
            </div>
          </div>

          {impact.affected === 0 && (
            <div className="flex items-center gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--ink-secondary)]">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--tone-success-ink)]" />
              <span>
                {isEn
                  ? "No blank/missing cells remain in this column."
                  : "当前作业列没有待处理的空白/未交单元格。"}
              </span>
            </div>
          )}

          {mode === "fill_default" && (
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                {isEn
                  ? `Default Score (0 - ${assignment.maxScore})`
                  : `默认分数（0 - ${assignment.maxScore}）`}
              </label>
              <input
                type="number"
                min={0}
                max={assignment.maxScore}
                step="0.5"
                required
                value={defaultScore}
                onChange={(e) => setDefaultScore(e.target.value)}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-sm font-semibold text-[var(--ink-primary)] tabular-nums focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
              {isEn ? "Batch Note (Optional)" : "批量操作备注（选填）"}
            </label>
            <input
              type="text"
              value={gradeNote}
              onChange={(e) => setGradeNote(e.target.value)}
              placeholder={
                mode === "excuse_missing"
                  ? isEn
                    ? "e.g., School event exemption"
                    : "例如：集体活动免评"
                  : isEn
                    ? "e.g., In-class participation default"
                    : "例如：随堂测验统一录分"
              }
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            />
          </div>

          <div className="flex items-start gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/50 px-3 py-2 text-[11px] text-[var(--ink-muted)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
            <span>
              {isEn
                ? "Batch updates are saved silently without sending individual parent notifications, and recorded in audit logs."
                : "批量操作默认静默落库（不逐条推送家长通知，避免通知风暴），并完整写入审计日志。"}
            </span>
          </div>

          {error && <p className="text-xs font-medium text-[var(--tone-danger-ink)]">{error}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[var(--surface-border)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
            >
              {t.confirm.cancel}
            </button>
            <button
              type="submit"
              disabled={submitting || impact.affected === 0}
              className="rounded-xl bg-[var(--role-primary)] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
            >
              {submitting
                ? t.common.saving
                : isEn
                  ? `Confirm (${impact.affected})`
                  : `确认执行（${impact.affected} 人）`}
            </button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}
