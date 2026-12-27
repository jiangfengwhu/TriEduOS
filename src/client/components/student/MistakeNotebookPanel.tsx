import {
  BookMarked,
  BookOpen,
  Camera,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Flame,
  Keyboard,
  Lightbulb,
  Loader2,
  Pencil,
  Play,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Trophy,
  X,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type SubmitEvent } from "react";
import {
  formatIntervalLabel,
  previewMistakeSchedule,
  reviewMistakeCard,
} from "../../../shared/fsrs-engine";
import {
  clampReviewElapsedMs,
  formatElapsedDuration,
  getVisionFailureMessage,
  localizeErrorReasonTag,
  parseErrorReason,
  PRESET_ERROR_REASONS,
  serializeErrorReason,
  toggleErrorReasonTag,
} from "../../../shared/mistake-utils";
import type {
  ClientAISettings,
  DueMistakesResponse,
  FsrsRating,
  Locale,
  MistakeDifficulty,
  MistakeMasteryStatus,
  MistakeNotebookItem,
  MistakePreviousFsrsSnapshot,
  MistakeReviewStats,
  StudentAssignmentDetail,
  StudentPracticeSession,
} from "../../../shared/types";
import {
  useAgentWorkspaceRefresh,
  useWorkspaceDraftConsumer,
} from "../../agent/useWorkspaceDraftConsumer";
import { AiPrefillBanner } from "../agent/AiPrefillBanner";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import { type AIDegradationInfo, extractAIDegradation } from "../../lib/ai-settings-api";
import { AIFallbackBanner } from "../AIFallbackBanner";
import { InlineContextualAgentBar } from "../agent/InlineContextualAgentBar";
import {
  buildStorageDownloadUrl,
  createStudentMistake,
  deleteStudentMistake,
  generateMistakePractice,
  getStudentMistakeReviewStats,
  importMistakeFromSubmission,
  listDueStudentMistakes,
  listStudentMistakes,
  listStudentPracticeSessions,
  recognizeMistakePhoto,
  reviewStudentMistake,
  sendAIChat,
  submitPracticeAnswers,
  undoStudentMistakeReview,
  updateStudentMistake,
  uploadStorageFile,
} from "../../lib/api";
import type { ProcessedPhotoResult } from "../../lib/image-preprocess";
import { formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorInfo, getLocalizedErrorMessage, type LocalizedErrorInfo } from "../../lib/errors";
import { toast } from "sonner";
import { localizeSubjectName } from "../../lib/subject";
import { getRetentionBadgeClasses } from "../../lib/ui-semantics";
import { TextbookChapterSelector } from "../textbooks/TextbookChapterSelector";
import { useConfirm } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { FileUploadDropzone } from "../ui/FileUploadDropzone";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { PhotoCaptureModal } from "../ui/PhotoCaptureModal";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";

interface MistakeNotebookPanelProps {
  assignments: StudentAssignmentDetail[];
  aiSettings: ClientAISettings;
  initialViewMode?: "all" | "due";
  onConsumeInitialViewMode?: () => void;
  onRefresh?: () => Promise<void>;
  onStartTutor: (opts: {
    subject?: string;
    mistakeId?: string;
    textbookId?: string;
    chapterId?: string;
    knowledgePoint?: string;
  }) => void;
  onOpenTextbookPage?: (opts: {
    textbookId: string;
    chapterId?: string | null;
    pageNumber?: number | null;
    subjectCode?: string | null;
  }) => void;
  focusMode?: boolean;
  onSetTransientFocusMode?: (enabled: boolean) => void;
  onSetFocusMode?: (enabled: boolean) => void;
}

function isOptionChecked(selectedValue: string, optionText: string): boolean {
  const normSel = selectedValue.trim();
  const normOpt = optionText.trim();
  if (!normSel || !normOpt) return false;
  if (normSel === normOpt) return true;
  if (/^[A-Za-z]$/.test(normSel)) {
    const letter = normSel.toUpperCase();
    return new RegExp(`^${letter}(?:[.)、:\\s]|$)`, "i").test(normOpt);
  }
  return false;
}

type PracticeQuestion = StudentPracticeSession["questions"][number];
type PracticeAnswerResult = StudentPracticeSession["answers"][number];

interface PracticeQuestionCardProps {
  question: PracticeQuestion;
  index: number;
  locale: Locale;
  isCompleted: boolean;
  currentAnswer: string;
  showHint: boolean;
  result: PracticeAnswerResult | undefined;
  isReflowing?: boolean;
  isReflowed?: boolean;
  pointsUnit: string;
  quizAnswerPlaceholder: string;
  practiceHideHintBtn: string;
  practiceHintBtn: string;
  practiceCorrectBadge: string;
  practiceReviewBadge: string;
  practiceReferenceLabel: string;
  practiceExplanationLabel: string;
  onChangeAnswer: (questionId: string, value: string) => void;
  onToggleHint: (questionId: string) => void;
  onReflowToMistakes?: (question: PracticeQuestion, result: PracticeAnswerResult) => void;
}

const PracticeQuestionCard = memo(function PracticeQuestionCard({
  question: q,
  index: idx,
  locale,
  isCompleted,
  currentAnswer,
  showHint,
  result,
  isReflowing,
  isReflowed,
  pointsUnit,
  quizAnswerPlaceholder,
  practiceHideHintBtn,
  practiceHintBtn,
  practiceCorrectBadge,
  practiceReviewBadge,
  practiceReferenceLabel,
  practiceExplanationLabel,
  onChangeAnswer,
  onToggleHint,
  onReflowToMistakes,
}: PracticeQuestionCardProps) {
  return (
    <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-1.5 text-sm font-semibold text-[var(--ink-primary)]">
          <span className="shrink-0">{idx + 1}.</span>
          <RichContentRenderer content={q.prompt} compact />
        </div>
        <span className="shrink-0 text-xs font-semibold text-teal-700 tabular-nums">
          {q.points} {pointsUnit}
        </span>
      </div>

      {q.options && q.options.length > 0 && (
        <div className="mt-2.5 space-y-1.5">
          {q.options.map((opt, optIdx) => {
            const checked = isOptionChecked(currentAnswer, opt);
            return (
              <label
                key={optIdx}
                className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs transition ${
                  checked
                    ? "border-emerald-300 bg-emerald-50/70 text-emerald-950"
                    : "border-transparent bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-emerald-50/40"
                }`}
              >
                <input
                  type="radio"
                  name={`practice-${q.id}`}
                  disabled={isCompleted}
                  checked={checked}
                  onChange={() => onChangeAnswer(q.id, opt)}
                  className="accent-emerald-600"
                />
                <div className="min-w-0 flex-1">
                  <RichContentRenderer content={opt} compact />
                </div>
              </label>
            );
          })}
        </div>
      )}

      {(!q.options || q.options.length === 0) && (
        <textarea
          rows={2}
          disabled={isCompleted}
          value={currentAnswer}
          onChange={(e) => onChangeAnswer(q.id, e.target.value)}
          placeholder={quizAnswerPlaceholder}
          className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)] disabled:bg-[var(--surface-muted)]"
        />
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => onToggleHint(q.id)}
          className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:text-amber-800"
        >
          <Lightbulb className="h-3.5 w-3.5" />
          {showHint ? practiceHideHintBtn : practiceHintBtn}
        </button>
      </div>

      {showHint && (
        <div className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <RichContentRenderer content={q.hint} compact />
        </div>
      )}

      {result && (
        <div
          className={`mt-3 rounded-lg p-3 text-xs ${
            result.isCorrect
              ? "border border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border border-amber-200 bg-amber-50 text-amber-900"
          }`}
        >
          <div className="flex items-center justify-between font-semibold tabular-nums">
            <span>{result.isCorrect ? practiceCorrectBadge : practiceReviewBadge}</span>
            <span>
              +{result.earnedPoints}/{result.maxPoints}
            </span>
          </div>
          <div className="mt-1.5">
            <span className="font-semibold">{practiceReferenceLabel}: </span>
            <RichContentRenderer content={q.referenceAnswer} compact />
          </div>
          <div className="mt-1.5">
            <span className="font-semibold">{practiceExplanationLabel}: </span>
            <RichContentRenderer content={q.explanation} compact />
          </div>
          {!result.isCorrect && onReflowToMistakes && (
            <div className="mt-2.5 flex justify-end border-t border-amber-200/70 pt-2">
              {isReflowed ? (
                <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-800">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {locale === "en" ? "Added to Mistake Notebook" : "已收入错题本"}
                </span>
              ) : (
                <button
                  type="button"
                  disabled={isReflowing}
                  onClick={() => onReflowToMistakes(q, result)}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-[var(--surface-card)] px-2.5 py-1 text-xs font-semibold text-amber-800 shadow-2xs transition hover:bg-amber-100 disabled:opacity-50"
                >
                  {isReflowing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  {locale === "en" ? "Add to Mistake Notebook" : "一键收入错题本"}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

function ErrorReasonDisplay({
  raw,
  locale,
  label,
}: {
  raw: string;
  locale: Locale;
  label: string;
}) {
  const { tags, detail } = useMemo(() => parseErrorReason(raw), [raw]);
  if (tags.length === 0 && !detail) return null;
  return (
    <div>
      <span className="font-semibold text-amber-700">{label}: </span>
      {tags.length > 0 && (
        <span className="mr-1.5 inline-flex flex-wrap items-center gap-1 align-middle">
          {tags.map((tag) => (
            <span
              key={tag}
              className="rounded-md bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-900"
            >
              {localizeErrorReasonTag(tag, locale)}
            </span>
          ))}
        </span>
      )}
      {detail && <RichContentRenderer content={detail} compact />}
    </div>
  );
}

function ErrorReasonChipPicker({
  value,
  locale,
  diagnosing,
  canDiagnose,
  onChange,
  onDiagnose,
}: {
  value: string;
  locale: Locale;
  diagnosing: boolean;
  canDiagnose: boolean;
  onChange: (nextValue: string) => void;
  onDiagnose: () => void;
}) {
  const selectedTags = useMemo(() => parseErrorReason(value).tags, [value]);
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {PRESET_ERROR_REASONS.map((chip) => {
        const active = selectedTags.includes(chip.tag);
        return (
          <button
            key={chip.tag}
            type="button"
            onClick={() => onChange(toggleErrorReasonTag(value, chip.tag))}
            className={`rounded-full border px-2.5 py-0.5 text-xs font-medium transition ${
              active
                ? "border-amber-400 bg-amber-100 text-amber-900"
                : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:border-amber-300 hover:bg-amber-50/50"
            }`}
          >
            {locale === "en" ? chip.labelEn : chip.labelZh}
          </button>
        );
      })}
      <button
        type="button"
        disabled={diagnosing || !canDiagnose}
        onClick={onDiagnose}
        title={
          locale === "en"
            ? "Use AI to diagnose likely error reason from question & answers"
            : "根据题干与作答一键 AI 诊断错因"
        }
        className="inline-flex items-center gap-1 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)] disabled:opacity-45"
      >
        {diagnosing ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Sparkles className="h-3 w-3" />
        )}
        {locale === "en" ? "AI Diagnose" : "AI 诊断错因"}
      </button>
    </div>
  );
}

interface MistakeFlipCardProps {
  mistake: MistakeNotebookItem;
  locale: Locale;
  isRevealed: boolean;
  isReviewing: boolean;
  isGeneratingPractice: boolean;
  masteryStyleClass: string;
  textbookLabel: string;
  labels: {
    masteryUnmastered: string;
    masteryReviewing: string;
    masteryMastered: string;
    flipPromptHint: string;
    flipRevealBtn: string;
    mistakeStudentAnswerLabel: string;
    mistakeCorrectAnswerLabel: string;
    mistakeErrorReasonLabel: string;
    mistakeNotesLabel: string;
    flipHideBtn: string;
    practiceCountLabel: string;
    generatingPractice: string;
    generatePracticeBtn: string;
    askTutorBtn: string;
    deleteMistakeBtn: string;
  };
  onUpdateMastery: (id: string, status: MistakeMasteryStatus) => void;
  onSetRevealed: (id: string, revealed: boolean) => void;
  onFsrsReview: (id: string, rating: FsrsRating) => void;
  onGeneratePractice: (mistake: MistakeNotebookItem) => void;
  onStartTutor: (mistake: MistakeNotebookItem) => void;
  onOpenTextbookPage?: (mistake: MistakeNotebookItem) => void;
  onEdit: (mistake: MistakeNotebookItem) => void;
  onDelete: (id: string) => void;
}

const MistakeFlipCard = memo(function MistakeFlipCard({
  mistake: mst,
  locale,
  isRevealed,
  isReviewing,
  isGeneratingPractice,
  masteryStyleClass,
  textbookLabel,
  labels,
  onUpdateMastery,
  onSetRevealed,
  onFsrsReview,
  onGeneratePractice,
  onStartTutor,
  onOpenTextbookPage,
  onEdit,
  onDelete,
}: MistakeFlipCardProps) {
  const hasRecallContent = Boolean(
    mst.studentAnswer || mst.correctAnswer || mst.errorReason || mst.notes,
  );

  const fsrsState = mst.fsrs;
  const serverPreview = mst.schedulePreview;
  const previews = useMemo(
    () =>
      serverPreview &&
      serverPreview[1] &&
      serverPreview[2] &&
      serverPreview[3] &&
      serverPreview[4]
        ? serverPreview
        : previewMistakeSchedule(
            fsrsState
              ? {
                  dueAt: fsrsState.dueAt,
                  fsrsState: fsrsState.state,
                  fsrsStability: fsrsState.stability,
                  fsrsDifficulty: fsrsState.difficulty,
                  fsrsReps: fsrsState.reps,
                  fsrsLapses: fsrsState.lapses,
                  fsrsScheduledDays: fsrsState.scheduledDays,
                  fsrsLearningSteps: fsrsState.learningSteps,
                  fsrsLastReviewAt: fsrsState.lastReviewAt,
                }
              : {},
          ),
    [fsrsState, serverPreview],
  );

  const ratingItems: Array<{
    rating: FsrsRating;
    label: string;
    cls: string;
  }> = [
    {
      rating: 1,
      label: locale === "en" ? "Again" : "重来",
      cls: "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100",
    },
    {
      rating: 2,
      label: locale === "en" ? "Hard" : "困难",
      cls: "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100",
    },
    {
      rating: 3,
      label: locale === "en" ? "Good" : "良好",
      cls: "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100",
    },
    {
      rating: 4,
      label: locale === "en" ? "Easy" : "简单",
      cls: "border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100",
    },
  ];

  return (
    <article
      className={`flex flex-col justify-between rounded-2xl border p-5 shadow-2xs transition ${
        isRevealed
          ? "border-emerald-200 bg-[var(--surface-card)]"
          : "border-[var(--surface-border)] bg-[var(--surface-card)] hover:border-emerald-200"
      }`}
    >
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800">
              {localizeSubjectName(mst.subject, locale)}
            </span>
            <span className="rounded-md bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
              {mst.knowledgePoint}
            </span>
            {(textbookLabel || (mst.textbookId && onOpenTextbookPage)) &&
              (mst.textbookId && onOpenTextbookPage ? (
                <button
                  type="button"
                  data-testid="mistake-open-textbook-btn"
                  onClick={() => onOpenTextbookPage(mst)}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--surface-border)] bg-[var(--role-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <BookOpen className="h-3 w-3 shrink-0" />
                  <span>
                    {textbookLabel || (locale === "en" ? "Textbook" : "关联教材")}
                    {mst.sourcePage && mst.sourcePage > 0
                      ? locale === "en"
                        ? ` · p.${mst.sourcePage}`
                        : ` · 第${mst.sourcePage}页`
                      : ""}
                  </span>
                  <span className="opacity-75">
                    {locale === "en" ? "· View Page" : "· 回看教材对应页"}
                  </span>
                </button>
              ) : (
                <span className="rounded-md bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-700">
                  {textbookLabel}
                  {mst.sourcePage && mst.sourcePage > 0
                    ? locale === "en"
                      ? ` · p.${mst.sourcePage}`
                      : ` · 第${mst.sourcePage}页`
                    : ""}
                </span>
              ))}
          </div>
          <select
            value={mst.masteryStatus}
            onChange={(e) => onUpdateMastery(mst.id, e.target.value as MistakeMasteryStatus)}
            className={`rounded-full px-2.5 py-1 text-xs font-semibold focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)] ${masteryStyleClass}`}
          >
            <option value="unmastered">{labels.masteryUnmastered}</option>
            <option value="reviewing">{labels.masteryReviewing}</option>
            <option value="mastered">{labels.masteryMastered}</option>
          </select>
        </div>

        {/* Question Prompt (Front of Flashcard) */}
        <div className="mt-3 text-sm font-semibold text-[var(--ink-primary)]">
          <RichContentRenderer content={mst.questionText} compact />
        </div>

        {mst.imageKey && (
          <div className="mt-2.5">
            <img
              src={buildStorageDownloadUrl(mst.imageKey, "inline")}
              alt={mst.knowledgePoint}
              className="max-h-48 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] object-contain"
            />
          </div>
        )}

        {/* FSRS Retrievability & Due Metadata Pill */}
        {mst.fsrs && (() => {
          const isDueNow = !mst.fsrs.dueAt || new Date(mst.fsrs.dueAt).getTime() <= Date.now();
          return (
            <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold ${
                  isDueNow ? "bg-[var(--role-soft)] text-[var(--role-soft-ink)]" : "bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
                }`}
              >
                <Clock className="h-3 w-3" />
                {isDueNow
                  ? locale === "en"
                    ? "Due Now"
                    : "今日到期"
                  : `${locale === "en" ? "Next" : "下次"}: ${mst.fsrs.dueAt ? formatLocalDate(mst.fsrs.dueAt, locale) : ""}`}
              </span>
              <span
                data-testid="mistake-retention-badge"
                className={`rounded-full px-2 py-0.5 font-semibold tabular-nums ${getRetentionBadgeClasses(mst.fsrs.retrievability)}`}
              >
                {locale === "en" ? "Retention" : "记忆保持率"}:{" "}
                {Math.round(mst.fsrs.retrievability * 100)}%
              </span>
              {mst.fsrs.reps > 0 && (
                <span className="text-[var(--ink-muted)] tabular-nums">
                  {locale === "en"
                    ? `${mst.fsrs.reps} reviews`
                    : `已复习 ${mst.fsrs.reps} 次`}
                </span>
              )}
            </div>
          );
        })()}

        {/* Active-Recall Flip Area (always rendered so pure-photo / prompt-only mistakes can be self-rated) */}
        <div className="mt-3">
          {!isRevealed ? (
            <div
              data-testid="mistake-active-recall-box"
              className="flex flex-col items-center justify-between gap-2.5 rounded-xl border border-dashed border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-4 py-3.5 text-center sm:flex-row sm:text-left"
            >
              <p className="text-xs font-medium text-[var(--tone-warning-ink)]">
                {hasRecallContent
                  ? labels.flipPromptHint
                  : locale === "en"
                    ? "Recall your solution from the prompt/photo, then flip to self-rate."
                    : "先对照题干或照片回忆解法，再翻面完成自评调度。"}
              </p>
              <button
                type="button"
                onClick={() => onSetRevealed(mst.id, true)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--tone-success-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--tone-success-ink)] shadow-2xs transition hover:bg-[var(--tone-success-bg)]"
              >
                <Eye className="h-3.5 w-3.5" />
                {hasRecallContent
                  ? labels.flipRevealBtn
                  : locale === "en"
                    ? "Flip to Self-Rate"
                    : "翻面自评"}
              </button>
            </div>
          ) : (
            <div className="space-y-2 rounded-xl border border-emerald-100 bg-emerald-50/30 p-3.5 text-xs text-[var(--ink-secondary)]">
              {hasRecallContent ? (
                <>
                  {mst.studentAnswer && (
                    <div>
                      <span className="font-semibold text-rose-700">
                        {labels.mistakeStudentAnswerLabel}:{" "}
                      </span>
                      <RichContentRenderer content={mst.studentAnswer} compact />
                    </div>
                  )}
                  {mst.correctAnswer && (
                    <div>
                      <span className="font-semibold text-emerald-700">
                        {labels.mistakeCorrectAnswerLabel}:{" "}
                      </span>
                      <RichContentRenderer content={mst.correctAnswer} compact />
                    </div>
                  )}
                  {mst.errorReason && (
                    <ErrorReasonDisplay
                      raw={mst.errorReason}
                      locale={locale}
                      label={labels.mistakeErrorReasonLabel}
                    />
                  )}
                  {mst.notes && (
                    <div>
                      <span className="font-semibold text-[var(--ink-secondary)]">
                        {labels.mistakeNotesLabel}:{" "}
                      </span>
                      <RichContentRenderer content={mst.notes} compact />
                    </div>
                  )}
                </>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200/80 bg-amber-50/60 px-3 py-2.5 text-xs text-amber-900">
                  <span>
                    {locale === "en"
                      ? "No written solution yet — self-check against the prompt/photo and rate your recall below."
                      : "暂无文字解析，请对照题图或题干自行核对思路并点击下方评分。"}
                  </span>
                  <button
                    type="button"
                    onClick={() => onEdit(mst)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                  >
                    <Pencil className="h-3 w-3" />
                    {locale === "en" ? "Add Solution" : "补充解析"}
                  </button>
                </div>
              )}
              {/* FSRS 4-Rating Spaced Repetition Buttons */}
              <div className="border-t border-emerald-100 pt-2.5">
                <p className="mb-1.5 text-xs font-semibold text-[var(--ink-secondary)]">
                  {locale === "en"
                    ? "Memory Self-Rating (Auto-Schedules Next Review)"
                    : "记忆自评（智能规划下次复习间隔）"}
                </p>
                <div className="grid grid-cols-4 gap-1.5">
                  {ratingItems.map((item) => (
                    <button
                      key={item.rating}
                      type="button"
                      disabled={isReviewing}
                      onClick={() => onFsrsReview(mst.id, item.rating)}
                      className={`flex flex-col items-center rounded-lg border px-2 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${item.cls}`}
                    >
                      <span>{item.label}</span>
                      <span className="mt-0.5 text-xs font-normal opacity-80">
                        {locale === "en"
                          ? previews[item.rating].intervalLabelEn
                          : previews[item.rating].intervalLabelZh}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => onSetRevealed(mst.id, false)}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-[var(--ink-muted)] hover:bg-[var(--surface-card)] hover:text-[var(--ink-primary)]"
                >
                  <RotateCcw className="h-3 w-3" />
                  {labels.flipHideBtn}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-border-subtle)] pt-3">
        <span className="text-xs text-[var(--ink-muted)] tabular-nums">
          {labels.practiceCountLabel}: {mst.practiceCount}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isGeneratingPractice}
            onClick={() => onGeneratePractice(mst)}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--role-primary-ink)] hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {isGeneratingPractice ? labels.generatingPractice : labels.generatePracticeBtn}
          </button>
          <button
            type="button"
            onClick={() => onStartTutor(mst)}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
          >
            {labels.askTutorBtn}
          </button>
          <button
            type="button"
            onClick={() => onEdit(mst)}
            title={locale === "en" ? "Edit mistake" : "编辑错题"}
            className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)]"
          >
            <Pencil className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onDelete(mst.id)}
            title={labels.deleteMistakeBtn}
            className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-rose-50 hover:text-rose-600"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>
    </article>
  );
});

interface ImmersiveReviewCardProps {
  mistake: MistakeNotebookItem;
  locale: Locale;
  currentIndex: number;
  totalCount: number;
  isRevealed: boolean;
  isReviewing: boolean;
  textbookLabel: string;
  labels: MistakeFlipCardProps["labels"];
  onReveal: () => void;
  onRate: (rating: FsrsRating) => void;
  onEdit: (mistake: MistakeNotebookItem) => void;
  onExit: () => void;
}

const ImmersiveReviewCard = memo(function ImmersiveReviewCard({
  mistake: mst,
  locale,
  currentIndex,
  totalCount,
  isRevealed,
  isReviewing,
  textbookLabel,
  labels,
  onReveal,
  onRate,
  onEdit,
  onExit,
}: ImmersiveReviewCardProps) {
  const hasRecallContent = Boolean(
    mst.studentAnswer || mst.correctAnswer || mst.errorReason || mst.notes,
  );
  const progressPct = totalCount > 0 ? Math.min(100, Math.round((currentIndex / totalCount) * 100)) : 0;
  const retentionPct = Math.round((mst.fsrs?.retrievability ?? 0) * 100);

  const immersiveFsrs = mst.fsrs;
  const immersiveServerPreview = mst.schedulePreview;
  const previews = useMemo(
    () =>
      immersiveServerPreview &&
      immersiveServerPreview[1] &&
      immersiveServerPreview[2] &&
      immersiveServerPreview[3] &&
      immersiveServerPreview[4]
        ? immersiveServerPreview
        : previewMistakeSchedule(
            immersiveFsrs
              ? {
                  dueAt: immersiveFsrs.dueAt,
                  fsrsState: immersiveFsrs.state,
                  fsrsStability: immersiveFsrs.stability,
                  fsrsDifficulty: immersiveFsrs.difficulty,
                  fsrsReps: immersiveFsrs.reps,
                  fsrsLapses: immersiveFsrs.lapses,
                  fsrsScheduledDays: immersiveFsrs.scheduledDays,
                  fsrsLearningSteps: immersiveFsrs.learningSteps,
                  fsrsLastReviewAt: immersiveFsrs.lastReviewAt,
                }
              : {},
          ),
    [immersiveFsrs, immersiveServerPreview],
  );

  const ratingButtons: Array<{
    rating: FsrsRating;
    keyHint: string;
    label: string;
    cls: string;
  }> = [
    {
      rating: 1,
      keyHint: "1",
      label: locale === "en" ? "Again" : "重来",
      cls: "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 active:scale-[0.98]",
    },
    {
      rating: 2,
      keyHint: "2",
      label: locale === "en" ? "Hard" : "困难",
      cls: "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 active:scale-[0.98]",
    },
    {
      rating: 3,
      keyHint: "3",
      label: locale === "en" ? "Good" : "良好",
      cls: "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 active:scale-[0.98]",
    },
    {
      rating: 4,
      keyHint: "4",
      label: locale === "en" ? "Easy" : "简单",
      cls: "border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100 active:scale-[0.98]",
    },
  ];

  return (
    <section
      data-testid="mistake-immersive-review"
      data-immersive-review-active="true"
      className="print-hidden mx-auto max-w-4xl space-y-3"
      aria-label={locale === "en" ? "Immersive Spaced Review Session" : "沉浸式单卡智能复习会话"}
    >
      {/* Slim Top Progress Bar */}
      <div className="rounded-xl border border-[var(--role-border)] bg-[var(--surface-card)] px-4 py-2.5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--role-primary)] px-2.5 py-0.5 text-xs font-bold text-white tabular-nums">
              <Play className="h-3 w-3" />
              {Math.min(currentIndex + 1, Math.max(1, totalCount))} / {Math.max(1, totalCount)}
            </span>
            <span className="rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] tabular-nums">
              {locale === "en" ? "Retention" : "记忆保持率"}: {retentionPct}%
            </span>
            <span className="hidden items-center gap-1 text-xs text-[var(--ink-muted)] sm:inline-flex">
              <Keyboard className="h-3.5 w-3.5" />
              {locale === "en"
                ? "Space: Flip · 1-4: Rate · Ctrl+Z: Undo · Esc: Exit"
                : "Space 翻面 · 1-4 评分 · Ctrl+Z 撤回 · Esc 退出"}
            </span>
          </div>
          <button
            type="button"
            onClick={onExit}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-3.5 w-3.5" />
            {locale === "en" ? "Exit Review" : "退出沉浸复习"}
          </button>
        </div>
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
          <div
            className="h-full rounded-full bg-[var(--role-primary)] transition-[width] duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* Centered Single Flashcard */}
      <article className="rounded-2xl border border-[var(--role-border)] bg-[var(--surface-card)] p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-md bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]">
              {localizeSubjectName(mst.subject, locale)}
            </span>
            <span className="rounded-md bg-[var(--surface-muted)] px-2.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
              {mst.knowledgePoint}
            </span>
            {textbookLabel && (
              <span className="rounded-md bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-700">
                {textbookLabel}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onEdit(mst)}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--ink-muted)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)]"
          >
            <Pencil className="h-3.5 w-3.5" />
            {locale === "en" ? "Edit" : "编辑"}
          </button>
        </div>

        <div className="mt-3 text-base font-semibold leading-relaxed text-[var(--ink-primary)]">
          <RichContentRenderer content={mst.questionText} />
        </div>

        {mst.imageKey && (
          <div className="mt-3 flex justify-center">
            <img
              src={buildStorageDownloadUrl(mst.imageKey, "inline")}
              alt={mst.knowledgePoint}
              className="max-h-56 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] object-contain"
            />
          </div>
        )}

        <div className="mt-4">
          {!isRevealed ? (
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-[var(--role-border)] bg-[var(--role-soft)] px-5 py-5 text-center">
              <p className="text-xs font-medium text-[var(--role-soft-ink)]">
                {hasRecallContent
                  ? labels.flipPromptHint
                  : locale === "en"
                    ? "Recall your solution from the question/photo, then flip to self-rate."
                    : "先对照题干或照片回忆解法，完成后翻面进行自评。"}
              </p>
              <button
                type="button"
                onClick={onReveal}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-[var(--role-primary)] px-6 py-2 text-sm font-semibold text-white shadow-xs transition hover:bg-[var(--role-primary-hover)]"
              >
                <Eye className="h-4 w-4" />
                {hasRecallContent
                  ? locale === "en"
                    ? "Show Answer (Space)"
                    : "翻面查看解析 (Space)"
                  : locale === "en"
                    ? "Flip to Self-Rate (Space)"
                    : "翻面自评 (Space)"}
              </button>
            </div>
          ) : (
            <div className="space-y-3.5">
              <div className="space-y-2 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] p-4 text-sm text-[var(--ink-primary)]">
                {hasRecallContent ? (
                  <>
                    {mst.studentAnswer && (
                      <div>
                        <span className="font-semibold text-rose-700">
                          {labels.mistakeStudentAnswerLabel}:{" "}
                        </span>
                        <RichContentRenderer content={mst.studentAnswer} compact />
                      </div>
                    )}
                    {mst.correctAnswer && (
                      <div>
                        <span className="font-semibold text-emerald-700">
                          {labels.mistakeCorrectAnswerLabel}:{" "}
                        </span>
                        <RichContentRenderer content={mst.correctAnswer} compact />
                      </div>
                    )}
                    {mst.errorReason && (
                      <ErrorReasonDisplay
                        raw={mst.errorReason}
                        locale={locale}
                        label={labels.mistakeErrorReasonLabel}
                      />
                    )}
                    {mst.notes && (
                      <div>
                        <span className="font-semibold text-[var(--ink-secondary)]">
                          {labels.mistakeNotesLabel}:{" "}
                        </span>
                        <RichContentRenderer content={mst.notes} compact />
                      </div>
                    )}
                  </>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
                    <span>
                      {locale === "en"
                        ? "No written solution yet — self-check against the prompt/photo and rate your recall below."
                        : "暂无文字解析，请对照题图或题干自行核对思路，并在下方评分推进复习计划。"}
                    </span>
                    <button
                      type="button"
                      onClick={() => onEdit(mst)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      {locale === "en" ? "Add Solution" : "补充解析"}
                    </button>
                  </div>
                )}
              </div>

              <div>
                <p className="mb-2 text-center text-xs font-semibold text-[var(--ink-secondary)]">
                  {locale === "en"
                    ? "How well did you recall this? (Press 1–4)"
                    : "回忆效果如何？（点击或按数字键 1–4 评分）"}
                </p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {ratingButtons.map((btn) => (
                    <button
                      key={btn.rating}
                      type="button"
                      disabled={isReviewing}
                      onClick={() => onRate(btn.rating)}
                      className={`flex min-h-14 flex-col items-center justify-center rounded-xl border px-3 py-2.5 text-xs font-bold transition disabled:opacity-50 ${btn.cls}`}
                    >
                      <span className="flex items-center gap-1">
                        <kbd className="rounded bg-[var(--surface-card)]/70 px-1.5 py-0.5 text-xs font-bold opacity-80">
                          {btn.keyHint}
                        </kbd>
                        <span>{btn.label}</span>
                      </span>
                      <span className="mt-1 text-xs font-medium opacity-80">
                        {locale === "en"
                          ? previews[btn.rating].intervalLabelEn
                          : previews[btn.rating].intervalLabelZh}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </article>
    </section>
  );
});

function ReviewClearedCelebration({
  locale,
  stats,
  canStartPractice,
  onBackToAll,
  onStartPractice,
}: {
  locale: Locale;
  stats: MistakeReviewStats;
  canStartPractice: boolean;
  onBackToAll: () => void;
  onStartPractice?: () => void;
}) {
  const maxDayCount = Math.max(1, ...stats.last7Days.map((d) => d.count));
  const dist = stats.ratingDistributionToday;
  return (
    <section
      data-testid="review-cleared-celebration"
      className="print-hidden mx-auto max-w-2xl rounded-2xl border-2 border-[var(--tone-success-border)] bg-[var(--surface-card)] p-6 text-center shadow-xs"
    >
      <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]">
        <Trophy className="h-7 w-7" />
      </div>
      <h3 className="mt-3 text-lg font-bold text-[var(--ink-primary)]">
        {locale === "en" ? "Today's Smart Review Cleared!" : "今日复习已清零！"}
      </h3>
      <p className="mt-1 text-xs text-[var(--ink-secondary)]">
        {locale === "en"
          ? "You finished every due mistake card for today. Great consistency!"
          : "太棒了！今日到期的所有错题都已完成记忆复习与间隔调度。"}
      </p>

      <div className="mt-5 grid grid-cols-3 gap-3">
        <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3">
          <p className="text-xs font-medium text-[var(--ink-muted)]">
            {locale === "en" ? "Reviewed Today" : "今日已复习"}
          </p>
          <p className="mt-1 text-xl font-bold text-[var(--tone-success-ink)] tabular-nums">
            {stats.reviewedToday}
          </p>
        </div>
        <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3">
          <p className="text-xs font-medium text-[var(--ink-muted)]">
            {locale === "en" ? "Current Streak" : "连续复习天数"}
          </p>
          <p className="mt-1 flex items-center justify-center gap-1 text-xl font-bold text-[var(--tone-warning-ink)] tabular-nums">
            <Flame className="h-4 w-4" />
            {stats.streakDays}
          </p>
        </div>
        <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3">
          <p className="text-xs font-medium text-[var(--ink-muted)]">
            {locale === "en" ? "Avg Time / Card" : "平均单卡耗时"}
          </p>
          <p className="mt-1 text-xl font-bold text-[var(--role-soft-ink)] tabular-nums">
            {formatElapsedDuration(stats.avgElapsedMsToday, locale)}
          </p>
        </div>
      </div>

      {/* Rating Distribution */}
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-xs">
        <span className="rounded-full bg-rose-50 px-2.5 py-1 font-semibold text-rose-700 tabular-nums">
          {locale === "en" ? "Again" : "重来"}: {dist.again}
        </span>
        <span className="rounded-full bg-amber-50 px-2.5 py-1 font-semibold text-amber-800 tabular-nums">
          {locale === "en" ? "Hard" : "困难"}: {dist.hard}
        </span>
        <span className="rounded-full bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-800 tabular-nums">
          {locale === "en" ? "Good" : "良好"}: {dist.good}
        </span>
        <span className="rounded-full bg-sky-50 px-2.5 py-1 font-semibold text-sky-800 tabular-nums">
          {locale === "en" ? "Easy" : "简单"}: {dist.easy}
        </span>
      </div>

      {/* 7-Day Activity Mini Bar */}
      {stats.last7Days.length > 0 && (
        <div className="mt-4 rounded-xl border border-[var(--surface-border-subtle)] bg-[var(--surface-card)]/90 px-4 py-3">
          <p className="mb-2 text-xs font-semibold text-[var(--ink-muted)]">
            {locale === "en" ? "Last 7 Days Review Activity" : "近 7 日复习频次"}
          </p>
          <div className="flex h-14 items-end justify-between gap-2">
            {stats.last7Days.map((day) => {
              const heightPct = day.count > 0 ? Math.max(18, Math.round((day.count / maxDayCount) * 100)) : 8;
              return (
                <div key={day.date} className="flex flex-1 flex-col items-center gap-1">
                  <div className="flex h-10 w-full items-end justify-center">
                    <div
                      title={`${day.date}: ${day.count}`}
                      className={`w-full max-w-7 rounded-t-md transition-[height,background-color] ${
                        day.count > 0 ? "bg-emerald-500" : "bg-[var(--surface-hover)]"
                      }`}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                  <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                    {day.date.slice(5)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={onBackToAll}
          className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
        >
          {locale === "en" ? "Back to All Mistakes" : "返回全部错题"}
        </button>
        {canStartPractice && onStartPractice && (
          <button
            type="button"
            onClick={onStartPractice}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-[var(--role-primary-ink)] hover:bg-[var(--role-primary-hover)]"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {locale === "en" ? "Try Variant Practice" : "发起举一反三练习"}
          </button>
        )}
      </div>
    </section>
  );
}

interface UndoableReviewRecord {
  mistakeId: string;
  originalMistake: MistakeNotebookItem;
  rating: FsrsRating;
  reviewLogId: string;
  previousSnapshot: MistakePreviousFsrsSnapshot;
  fromImmersive: boolean;
  reQueued: boolean;
  wasInDueQueue: boolean;
  elapsedMs: number;
}

const EMPTY_REVIEW_STATS: MistakeReviewStats = {
  reviewedToday: 0,
  ratingDistributionToday: { again: 0, hard: 0, good: 0, easy: 0 },
  avgElapsedMsToday: 0,
  streakDays: 0,
  last7Days: [],
};

function getLocalIsoDate(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 判断错题当前是否属于待复习队列（未掌握且已到期或尚未排期） */
export function isMistakeCurrentlyDue(card: MistakeNotebookItem, nowMs: number = Date.now()): boolean {
  if (card.masteryStatus === "mastered") return false;
  const rawDueAt = card.fsrs?.dueAt ?? card.dueAt;
  if (!rawDueAt) return true;
  const parsed = new Date(rawDueAt).getTime();
  if (Number.isNaN(parsed)) return true;
  return parsed <= nowMs;
}

/** 单卡评分后的待复习汇总增量更新，避免用单页剩余条数覆盖真实总数 */
export function applyDueSummaryAfterReview(
  prev: DueMistakesResponse | null,
  params: {
    mistakeId: string;
    optimisticCard: MistakeNotebookItem;
    reQueued: boolean;
    wasInDueQueue: boolean;
  },
): DueMistakesResponse | null {
  if (!prev) return prev;
  const { mistakeId, optimisticCard, reQueued, wasInDueQueue } = params;
  const curItems = prev.items ?? prev.dueMistakes ?? [];
  const baseTotal = prev.totalDue ?? prev.dueCount ?? curItems.length;
  const nextItems = reQueued
    ? curItems.map((m) => (m.id === mistakeId ? optimisticCard : m))
    : curItems.filter((m) => m.id !== mistakeId);
  const nextTotalDue =
    reQueued || !wasInDueQueue
      ? Math.max(baseTotal, nextItems.length)
      : Math.max(nextItems.length, baseTotal - 1);
  return {
    ...prev,
    items: nextItems,
    dueMistakes: nextItems,
    dueCount: nextTotalDue,
    totalDue: nextTotalDue,
    reviewedToday: (prev.reviewedToday ?? 0) + 1,
  };
}

/** 撤回单卡评分后的待复习汇总增量恢复 */
export function applyDueSummaryAfterUndo(
  prev: DueMistakesResponse | null,
  params: {
    restored: MistakeNotebookItem;
    reQueued: boolean;
    wasInDueQueue: boolean;
  },
): DueMistakesResponse | null {
  if (!prev) return prev;
  const { restored, reQueued, wasInDueQueue } = params;
  const curItems = prev.items ?? prev.dueMistakes ?? [];
  const baseTotal = prev.totalDue ?? prev.dueCount ?? curItems.length;
  if (!wasInDueQueue) {
    const keptTotal = Math.max(baseTotal, curItems.length);
    return {
      ...prev,
      items: curItems,
      dueMistakes: curItems,
      dueCount: keptTotal,
      totalDue: keptTotal,
      reviewedToday: Math.max(0, (prev.reviewedToday ?? 1) - 1),
    };
  }
  const filtered = curItems.filter((m) => m.id !== restored.id);
  const nextItems = [restored, ...filtered];
  const nextTotalDue = reQueued
    ? Math.max(baseTotal, nextItems.length)
    : Math.max(nextItems.length, baseTotal + 1);
  return {
    ...prev,
    items: nextItems,
    dueMistakes: nextItems,
    dueCount: nextTotalDue,
    totalDue: nextTotalDue,
    reviewedToday: Math.max(0, (prev.reviewedToday ?? 1) - 1),
  };
}

/** 同步增减今日复习统计与近 7 天今日柱状条计数 */
export function applyReviewStatsDelta(
  prev: MistakeReviewStats,
  rating: FsrsRating,
  delta: 1 | -1,
  elapsedMs: number,
  todayDate?: string,
): MistakeReviewStats {
  const nextReviewed = Math.max(0, prev.reviewedToday + delta);
  const nextDist = { ...prev.ratingDistributionToday };
  if (rating === 1) nextDist.again = Math.max(0, nextDist.again + delta);
  if (rating === 2) nextDist.hard = Math.max(0, nextDist.hard + delta);
  if (rating === 3) nextDist.good = Math.max(0, nextDist.good + delta);
  if (rating === 4) nextDist.easy = Math.max(0, nextDist.easy + delta);
  const nextAvg =
    delta === 1
      ? nextReviewed === 1
        ? elapsedMs
        : Math.round((prev.avgElapsedMsToday * prev.reviewedToday + elapsedMs) / nextReviewed)
      : nextReviewed === 0
        ? 0
        : prev.avgElapsedMsToday;
  const nextStreak = delta === 1 ? Math.max(1, prev.streakDays) : prev.streakDays;

  let nextLast7Days = prev.last7Days;
  if (prev.last7Days.length > 0) {
    const lastIdx = prev.last7Days.length - 1;
    const lastDay = prev.last7Days[lastIdx];
    if (!todayDate || lastDay.date === todayDate) {
      nextLast7Days = prev.last7Days.map((day, idx) =>
        idx === lastIdx ? { ...day, count: Math.max(0, day.count + delta) } : day,
      );
    }
  }

  return {
    ...prev,
    reviewedToday: nextReviewed,
    ratingDistributionToday: nextDist,
    avgElapsedMsToday: nextAvg,
    streakDays: nextStreak,
    last7Days: nextLast7Days,
  };
}

/** 沉浸复习队列编辑同步：即时替换匹配错题 */
export function syncMistakeItemInList(
  items: MistakeNotebookItem[],
  updated: MistakeNotebookItem,
): MistakeNotebookItem[] {
  return items.map((m) => (m.id === updated.id ? updated : m));
}

/** 解析作业导入错题反馈文案（含 createdCount === 0 零错题提示分支） */
export function resolveImportSubmissionNotice(
  res: { alreadyImported?: boolean; createdCount: number },
  locale: Locale,
  messages: {
    importDuplicateNotice: string;
    importSplitNotice: string;
    mistakeImportedSuccess: string;
  },
): string {
  if (res.alreadyImported) {
    return messages.importDuplicateNotice;
  }
  if (res.createdCount === 0) {
    const isZh = locale !== "en";
    return isZh ? "该作业无错题需收录" : "No mistakes to import from this assignment";
  }
  if (res.createdCount > 1) {
    return messages.importSplitNotice.replace("{count}", String(res.createdCount));
  }
  return messages.mistakeImportedSuccess;
}

function isEditableFocusTarget(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName.toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export function MistakeNotebookPanel({
  assignments,
  aiSettings,
  initialViewMode,
  onConsumeInitialViewMode,
  onRefresh,
  onStartTutor,
  onOpenTextbookPage,
  focusMode = false,
  onSetTransientFocusMode,
  onSetFocusMode,
}: MistakeNotebookPanelProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const [mistakes, setMistakes] = useState<MistakeNotebookItem[]>([]);
  const [dueSummary, setDueSummary] = useState<DueMistakesResponse | null>(null);
  const [reviewStats, setReviewStats] = useState<MistakeReviewStats>(EMPTY_REVIEW_STATS);
  const [practiceSessions, setPracticeSessions] = useState<StudentPracticeSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<"all" | "due">(initialViewMode ?? "all");

  useEffect(() => {
    if (initialViewMode) {
      setViewMode(initialViewMode);
      onConsumeInitialViewMode?.();
    }
  }, [initialViewMode, onConsumeInitialViewMode]);
  const [masteryFilter, setMasteryFilter] = useState<string>("all");
  const [subjectFilter, setSubjectFilter] = useState<string>("all");
  const [difficultyFilter, setDifficultyFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  // Immersive FSRS single-card review queue state
  const [immersiveMode, setImmersiveMode] = useState(false);
  const [showFocusFilters, setShowFocusFilters] = useState(false);
  const autoEnteredFocusRef = useRef(false);
  const [immersiveQueue, setImmersiveQueue] = useState<MistakeNotebookItem[]>([]);
  const [immersiveTotal, setImmersiveTotal] = useState(0);
  const [immersiveCompleted, setImmersiveCompleted] = useState(0);
  const [immersiveRevealed, setImmersiveRevealed] = useState(false);
  const [lastUndoableReview, setLastUndoableReview] = useState<UndoableReviewRecord | null>(null);
  const [undoingReview, setUndoingReview] = useState(false);

  // Per-card visibility-aware active viewing timer
  const activeCardTimerRef = useRef<{
    cardId: string | null;
    startedAt: number | null;
    accumulatedMs: number;
  }>({ cardId: null, startedAt: null, accumulatedMs: 0 });
  const gridRevealTimestampsRef = useRef<Record<string, number>>({});

  // Active-recall flip card state (hidden by default)
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});

  // Manual creation form & photo capture
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [photoModalOpen, setPhotoModalOpen] = useState(false);
  const [photoModalTarget, setPhotoModalTarget] = useState<"create" | "edit">("create");
  const [imageKey, setImageKey] = useState<string | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [recognizingPhoto, setRecognizingPhoto] = useState(false);
  const [visionError, setVisionError] = useState<string | null>(null);
  const [visionErrorInfo, setVisionErrorInfo] = useState<LocalizedErrorInfo | null>(null);
  const [diagnosingCreate, setDiagnosingCreate] = useState(false);
  const [subject, setSubject] = useState("");
  const [knowledgePoint, setKnowledgePoint] = useState("");
  const [textbookId, setTextbookId] = useState<string | null>(null);
  const [chapterId, setChapterId] = useState<string | null>(null);
  const [questionText, setQuestionText] = useState("");
  const [studentAnswer, setStudentAnswer] = useState("");
  const [correctAnswer, setCorrectAnswer] = useState("");
  const [errorReason, setErrorReason] = useState("");
  const [difficulty, setDifficulty] = useState<MistakeDifficulty>("medium");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  // Edit mistake modal (focus trap & Escape handled by Radix Dialog)
  const [editingMistake, setEditingMistake] = useState<MistakeNotebookItem | null>(null);
  const [editImagePreviewUrl, setEditImagePreviewUrl] = useState<string | null>(null);
  const [editVisionError, setEditVisionError] = useState<string | null>(null);
  const [editVisionErrorInfo, setEditVisionErrorInfo] = useState<LocalizedErrorInfo | null>(null);
  const [recognizingEditPhoto, setRecognizingEditPhoto] = useState(false);
  const [diagnosingEdit, setDiagnosingEdit] = useState(false);

  const mistakeBridgeLayer = useMemo(() => {
    const entities: Array<{
      type: "mistake";
      id: string;
      label: string;
      sublabel?: string;
    }> = [];

    if (editingMistake) {
      entities.push({
        type: "mistake",
        id: editingMistake.id,
        label: editingMistake.knowledgePoint || editingMistake.questionText.slice(0, 28),
        sublabel: editingMistake.subject,
      });
    } else {
      const revealedList = mistakes.filter((m) => revealedIds[m.id]);
      const sourceList = revealedList.length > 0 ? revealedList : mistakes;
      for (const m of sourceList.slice(0, 3)) {
        entities.push({
          type: "mistake",
          id: m.id,
          label: m.knowledgePoint || m.questionText.slice(0, 28),
          sublabel: m.subject,
        });
      }
    }

    const dueCount = dueSummary?.dueCount ?? 0;
    const filterDesc = [
      viewMode === "due" ? "仅看到期复习" : "全部错题",
      subjectFilter !== "all" ? `学科:${subjectFilter}` : "",
      masteryFilter !== "all" ? `掌握状态:${masteryFilter}` : "",
    ]
      .filter(Boolean)
      .join(" / ");

    return {
      entities,
      summary: `错题本共 ${mistakes.length} 题（到期复习 ${dueCount} 题，视图：${filterDesc}）`,
    };
  }, [dueSummary?.dueCount, editingMistake, masteryFilter, mistakes, revealedIds, subjectFilter, viewMode]);

  const mistakeDraftConsumer = useWorkspaceDraftConsumer({
    sourceId: "mistake-notebook",
    contextLayer: mistakeBridgeLayer,
    targetTab: "mistakes",
    formKeys: ["student_mistake"],
    captureSnapshot: () => ({
      showCreateForm,
      subject,
      knowledgePoint,
      questionText,
      studentAnswer,
      correctAnswer,
      errorReason,
      difficulty,
      notes,
    }),
    restoreSnapshot: (snap) => {
      setShowCreateForm(snap.showCreateForm);
      setSubject(snap.subject);
      setKnowledgePoint(snap.knowledgePoint);
      setQuestionText(snap.questionText);
      setStudentAnswer(snap.studentAnswer);
      setCorrectAnswer(snap.correctAnswer);
      setErrorReason(snap.errorReason);
      setDifficulty(snap.difficulty);
      setNotes(snap.notes);
    },
    onApplyDraft: (values) => {
      setShowCreateForm(true);
      if (typeof values.subject === "string" && values.subject.trim()) {
        setSubject(values.subject.trim());
      }
      if (typeof values.knowledgePoint === "string" && values.knowledgePoint.trim()) {
        setKnowledgePoint(values.knowledgePoint.trim());
      }
      if (typeof values.questionText === "string" && values.questionText.trim()) {
        setQuestionText(values.questionText.trim());
      }
      if (typeof values.studentAnswer === "string") {
        setStudentAnswer(values.studentAnswer);
      }
      if (typeof values.correctAnswer === "string") {
        setCorrectAnswer(values.correctAnswer);
      }
      if (typeof values.errorReason === "string") {
        setErrorReason(values.errorReason);
      }
      if (
        values.difficulty === "easy" ||
        values.difficulty === "medium" ||
        values.difficulty === "hard"
      ) {
        setDifficulty(values.difficulty);
      }
      if (typeof values.notes === "string") {
        setNotes(values.notes);
      }
      return true;
    },
  });
  const [lastReviewedMistake, setLastReviewedMistake] = useState<MistakeNotebookItem | null>(null);
  const [editForm, setEditForm] = useState({
    subject: "",
    knowledgePoint: "",
    questionText: "",
    studentAnswer: "",
    correctAnswer: "",
    errorReason: "",
    difficulty: "medium" as MistakeDifficulty,
    notes: "",
    textbookId: null as string | null,
    chapterId: null as string | null,
    imageKey: null as string | null,
  });
  const [savingEdit, setSavingEdit] = useState(false);

  // Active practice runner
  const [activePractice, setActivePractice] = useState<StudentPracticeSession | null>(null);
  const [practiceDegradation, setPracticeDegradation] = useState<AIDegradationInfo | null>(null);
  const [practiceAnswers, setPracticeAnswers] = useState<Record<string, string>>({});
  const [revealedHints, setRevealedHints] = useState<Record<string, boolean>>({});
  const [generatingForId, setGeneratingForId] = useState<string | null>(null);
  const [submittingPractice, setSubmittingPractice] = useState(false);
  const [practiceFsrsFeedback, setPracticeFsrsFeedback] = useState<{
    masteryStatus: MistakeMasteryStatus;
    intervalLabel: string;
    reps: number;
  } | null>(null);
  const [reflowingQuestionId, setReflowingQuestionId] = useState<string | null>(null);
  const [reflowedQuestionIds, setReflowedQuestionIds] = useState<Record<string, boolean>>({});
  const [importingSubId, setImportingSubId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorInfo, setErrorInfo] = useState<LocalizedErrorInfo | null>(null);

  const dueItems = useMemo(
    () => dueSummary?.items ?? dueSummary?.dueMistakes ?? [],
    [dueSummary],
  );
  const dueCount = dueSummary?.dueCount ?? dueSummary?.totalDue ?? dueItems.length;

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [mRes, dRes, pRes, statsRes] = await Promise.all([
        listStudentMistakes({
          masteryStatus: masteryFilter !== "all" ? masteryFilter : undefined,
          subject: subjectFilter !== "all" ? subjectFilter : undefined,
          difficulty: difficultyFilter !== "all" ? difficultyFilter : undefined,
          q: searchQuery.trim() || undefined,
          dueOnly: viewMode === "due",
        }),
        listDueStudentMistakes().catch(() => null),
        listStudentPracticeSessions(),
        getStudentMistakeReviewStats().catch(() => null),
      ]);
      setMistakes(mRes.mistakes);
      if (dRes) {
        setDueSummary(dRes);
        if (dRes.stats) {
          setReviewStats(dRes.stats);
        }
      }
      if (statsRes) {
        setReviewStats(statsRes);
      }
      setPracticeSessions(pRes.sessions);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoading(false);
    }
  }, [difficultyFilter, masteryFilter, searchQuery, subjectFilter, t, viewMode]);

  const subjectOptions = useMemo(() => {
    const set = new Set<string>(["数学", "物理", "化学", "英语", "语文"]);
    for (const m of mistakes) {
      if (m.subject) set.add(m.subject);
    }
    for (const m of dueItems) {
      if (m.subject) set.add(m.subject);
    }
    return Array.from(set);
  }, [dueItems, mistakes]);

  // Active card elapsed timer (pauses on tab visibility hidden)
  const currentImmersiveCard = immersiveMode ? immersiveQueue[0] ?? null : null;
  const currentImmersiveCardId = currentImmersiveCard?.id ?? null;

  useEffect(() => {
    if (!currentImmersiveCardId) {
      activeCardTimerRef.current = { cardId: null, startedAt: null, accumulatedMs: 0 };
      return;
    }
    activeCardTimerRef.current = {
      cardId: currentImmersiveCardId,
      startedAt: document.hidden ? null : Date.now(),
      accumulatedMs: 0,
    };
  }, [currentImmersiveCardId]);

  useEffect(() => {
    function handleVisibilityChange() {
      const timer = activeCardTimerRef.current;
      if (!timer.cardId) return;
      if (document.hidden) {
        if (timer.startedAt !== null) {
          timer.accumulatedMs += Date.now() - timer.startedAt;
          timer.startedAt = null;
        }
      } else if (timer.startedAt === null) {
        timer.startedAt = Date.now();
      }
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, []);

  function consumeCardElapsedMs(mistakeId: string, fromImmersive: boolean): number {
    if (fromImmersive && activeCardTimerRef.current.cardId === mistakeId) {
      const timer = activeCardTimerRef.current;
      const running = timer.startedAt !== null ? Date.now() - timer.startedAt : 0;
      return clampReviewElapsedMs(timer.accumulatedMs + running);
    }
    const revealedAt = gridRevealTimestampsRef.current[mistakeId];
    if (revealedAt) {
      delete gridRevealTimestampsRef.current[mistakeId];
      return clampReviewElapsedMs(Date.now() - revealedAt);
    }
    return 1500;
  }

  const applyTransientFocus = onSetTransientFocusMode ?? onSetFocusMode;

  const exitImmersiveReview = useCallback(() => {
    setImmersiveMode(false);
    if (autoEnteredFocusRef.current) {
      autoEnteredFocusRef.current = false;
      applyTransientFocus?.(false);
    }
  }, [applyTransientFocus]);

  useEffect(() => {
    return () => {
      if (autoEnteredFocusRef.current) {
        autoEnteredFocusRef.current = false;
        applyTransientFocus?.(false);
      }
    };
  }, [applyTransientFocus]);

  function startImmersiveReview() {
    const queueSource = dueItems.length > 0 ? dueItems : viewMode === "due" ? mistakes : [];
    setViewMode("due");
    setImmersiveQueue(queueSource);
    setImmersiveTotal(queueSource.length);
    setImmersiveCompleted(0);
    setImmersiveRevealed(false);
    setImmersiveMode(true);
    if (applyTransientFocus) {
      autoEnteredFocusRef.current = true;
      applyTransientFocus(true);
    }
    setError(null);
    setNotice(null);
  }

  async function runPhotoRecognition(
    target: "create" | "edit",
    dataUrl: string,
    uploadedKey?: string | null,
  ) {
    if (target === "create") {
      setRecognizingPhoto(true);
      setVisionError(null);
    } else {
      setRecognizingEditPhoto(true);
      setEditVisionError(null);
    }
    try {
      const providerCfg = getActiveProviderRequestConfig(aiSettings);
      const rec = await recognizeMistakePhoto({
        imageDataUrl: dataUrl,
        imageKey: uploadedKey ?? undefined,
        subject: (target === "create" ? subject : editForm.subject) || undefined,
        locale,
        ...providerCfg,
      });
      if (rec.recognized && rec.draft) {
        if (target === "create") {
          if (rec.draft.subject) setSubject(rec.draft.subject);
          if (rec.draft.knowledgePoint) setKnowledgePoint(rec.draft.knowledgePoint);
          if (rec.draft.questionText) setQuestionText(rec.draft.questionText);
          if (rec.draft.studentAnswer) setStudentAnswer(rec.draft.studentAnswer);
          if (rec.draft.correctAnswer) setCorrectAnswer(rec.draft.correctAnswer);
          if (rec.draft.errorReason) setErrorReason(rec.draft.errorReason);
          setNotice(
            locale === "en"
              ? "Photo recognized! Fields auto-filled — please review and save."
              : "AI 已识别错题照片并自动填充字段，请核对后保存。",
          );
        } else {
          setEditForm((prev) => ({
            ...prev,
            subject: rec.draft?.subject || prev.subject,
            knowledgePoint: rec.draft?.knowledgePoint || prev.knowledgePoint,
            questionText: rec.draft?.questionText || prev.questionText,
            studentAnswer: rec.draft?.studentAnswer || prev.studentAnswer,
            correctAnswer: rec.draft?.correctAnswer || prev.correctAnswer,
            errorReason: rec.draft?.errorReason || prev.errorReason,
          }));
          setNotice(
            locale === "en"
              ? "Photo recognized and applied to the edit form."
              : "已完成重新识题并填充至编辑表单。",
          );
        }
      } else {
        const msg = getVisionFailureMessage(rec.reason, locale);
        if (target === "create") {
          setVisionError(msg);
          setVisionErrorInfo(null);
        } else {
          setEditVisionError(msg);
          setEditVisionErrorInfo(null);
        }
      }
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t);
      if (target === "create") {
        setVisionError(info.message);
        setVisionErrorInfo(info);
      } else {
        setEditVisionError(info.message);
        setEditVisionErrorInfo(info);
      }
    } finally {
      if (target === "create") {
        setRecognizingPhoto(false);
      } else {
        setRecognizingEditPhoto(false);
      }
    }
  }

  async function handlePhotoConfirmed(result: ProcessedPhotoResult) {
    setPhotoModalOpen(false);
    setError(null);
    setNotice(null);
    try {
      const uploaded = await uploadStorageFile({
        file: result.file,
        category: "mistake-photos",
        scopeId: "self",
      });
      if (photoModalTarget === "edit") {
        setEditForm((prev) => ({ ...prev, imageKey: uploaded.object.key }));
        setEditImagePreviewUrl(result.dataUrl);
        setEditVisionError(null);
        setNotice(
          locale === "en"
            ? "Enhanced photo attached. Click Recognize Photo if you want to auto-fill fields."
            : "已上传增强压缩后的错题照片，可按需点击「重新识别」自动填充题干与解析。",
        );
        return;
      }

      setImageKey(uploaded.object.key);
      setImagePreviewUrl(result.dataUrl);
      setShowCreateForm(true);
      await runPhotoRecognition("create", result.dataUrl, uploaded.object.key);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    }
  }

  async function handleAIDiagnoseErrorReason(target: "create" | "edit") {
    const qText = (target === "create" ? questionText : editForm.questionText).trim();
    if (!qText) return;
    const subj = (target === "create" ? subject : editForm.subject).trim();
    const sAns = (target === "create" ? studentAnswer : editForm.studentAnswer).trim();
    const cAns = (target === "create" ? correctAnswer : editForm.correctAnswer).trim();

    if (target === "create") setDiagnosingCreate(true);
    else setDiagnosingEdit(true);
    setError(null);
    try {
      const providerCfg = getActiveProviderRequestConfig(aiSettings);
      const presetList = PRESET_ERROR_REASONS.map((p) => p.tag).join("、");
      const prompt =
        locale === "en"
          ? `Diagnose this K12 mistake concisely. Pick the single most fitting tag from [${presetList}] and write one short sentence explaining the root cause and fix.\nSubject: ${subj || "General"}\nQuestion: ${qText}\nStudent Answer: ${sAns || "(blank)"}\nCorrect Answer: ${cAns || "(blank)"}\nReply format: [Tag] concise reason`
          : `请简明诊断这道 K12 错题的错因：从【${presetList}】中选出最匹配的一个标签，并用一句话概括错误根因与避坑要点。\n学科：${subj || "综合"}\n题干：${qText}\n我的作答：${sAns || "（空）"}\n参考正解：${cAns || "（空）"}\n输出格式：[标签] 一句话错因分析`;
      const res = await sendAIChat({
        ...providerCfg,
        role: "student",
        locale,
        messages: [{ role: "user", content: prompt }],
      });
      const reply = (res.reply ?? "").trim();
      const matchedPreset = PRESET_ERROR_REASONS.find((p) => reply.includes(p.tag));
      const cleaned = reply
        .replace(/^【[^】]+】\s*/g, "")
        .replace(/^\[[^\]]+\]\s*/g, "")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)[0] ?? "";
      const suggested = serializeErrorReason(
        matchedPreset ? [matchedPreset.tag] : ["思路卡壳"],
        cleaned.slice(0, 120),
      );
      if (target === "create") {
        setErrorReason(suggested);
      } else {
        setEditForm((prev) => ({ ...prev, errorReason: suggested }));
      }
      setNotice(
        locale === "en"
          ? "AI error diagnosis applied."
          : "已完成 AI 错因诊断并填入错因栏。",
      );
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t);
      setError(info.message);
      setErrorInfo(info);
    } finally {
      if (target === "create") setDiagnosingCreate(false);
      else setDiagnosingEdit(false);
    }
  }

  function applyStatsDelta(prev: MistakeReviewStats, rating: FsrsRating, delta: 1 | -1, elapsedMs: number): MistakeReviewStats {
    return applyReviewStatsDelta(prev, rating, delta, elapsedMs, getLocalIsoDate());
  }

  async function handleFsrsReview(
    mistakeId: string,
    rating: FsrsRating,
    options?: { fromImmersive?: boolean },
  ) {
    const fromImmersive = Boolean(options?.fromImmersive);
    const targetCard =
      (fromImmersive ? immersiveQueue.find((m) => m.id === mistakeId) : null) ??
      mistakes.find((m) => m.id === mistakeId) ??
      dueItems.find((m) => m.id === mistakeId);
    if (!targetCard) return;

    const elapsedMs = consumeCardElapsedMs(mistakeId, fromImmersive);

    // Save snapshots for rollback if API request fails
    const prevMistakes = mistakes;
    const prevDueSummary = dueSummary;
    const prevStats = reviewStats;
    const prevImmersiveQueue = immersiveQueue;
    const prevImmersiveCompleted = immersiveCompleted;
    const prevImmersiveRevealed = immersiveRevealed;

    // Optimistic FSRS calculation
    const optimisticOutcome = reviewMistakeCard(
      targetCard.fsrs
        ? {
            dueAt: targetCard.fsrs.dueAt,
            fsrsState: targetCard.fsrs.state,
            fsrsStability: targetCard.fsrs.stability,
            fsrsDifficulty: targetCard.fsrs.difficulty,
            fsrsReps: targetCard.fsrs.reps,
            fsrsLapses: targetCard.fsrs.lapses,
            fsrsScheduledDays: targetCard.fsrs.scheduledDays,
            fsrsLearningSteps: targetCard.fsrs.learningSteps,
            fsrsLastReviewAt: targetCard.fsrs.lastReviewAt,
          }
        : {},
      rating,
    );

    const optimisticCard: MistakeNotebookItem = {
      ...targetCard,
      dueAt: optimisticOutcome.fsrs.dueAt,
      fsrs: optimisticOutcome.fsrs,
      masteryStatus: optimisticOutcome.derivedMasteryStatus,
      practiceCount: targetCard.practiceCount + 1,
      lastPracticedAt: new Date().toISOString(),
    };

    const reQueued = fromImmersive && rating === 1;
    const wasInDueQueue =
      dueItems.some((m) => m.id === mistakeId) || isMistakeCurrentlyDue(targetCard);
    setLastReviewedMistake(optimisticCard);

    setReviewingId(mistakeId);
    setError(null);
    setRevealedIds((prev) => ({ ...prev, [mistakeId]: false }));

    // Local flicker-free optimistic updates
    setMistakes((prev) =>
      viewMode === "due" && !reQueued
        ? prev.filter((m) => m.id !== mistakeId)
        : prev.map((m) => (m.id === mistakeId ? optimisticCard : m)),
    );
    setDueSummary((prev) =>
      applyDueSummaryAfterReview(prev, {
        mistakeId,
        optimisticCard,
        reQueued,
        wasInDueQueue,
      }),
    );
    setReviewStats((prev) => applyStatsDelta(prev, rating, 1, elapsedMs));

    if (fromImmersive) {
      setImmersiveRevealed(false);
      setImmersiveQueue((prev) => {
        const rest = prev.filter((m) => m.id !== mistakeId);
        return reQueued ? [...rest, optimisticCard] : rest;
      });
      if (!reQueued) {
        setImmersiveCompleted((c) => c + 1);
      }
    }

    try {
      const res = await reviewStudentMistake(mistakeId, { rating, elapsedMs });
      const serverCard = res.mistake;
      const dueMs = serverCard.fsrs?.dueAt
        ? Math.max(60000, new Date(serverCard.fsrs.dueAt).getTime() - Date.now())
        : 60000;
      const intervalStr = formatIntervalLabel(Math.round(dueMs / 60000), locale);

      setNotice(
        reQueued
          ? locale === "en"
            ? `Rated Again (${intervalStr}) — re-queued at the end of this session.`
            : `已评为「重来」（${intervalStr}），已排入本次队列末尾再次巩固。`
          : locale === "en"
            ? `Smart review scheduled next practice in ${intervalStr}.`
            : `智能复习计划已更新：下次复习间隔 ${intervalStr}。`,
      );

      // Reconcile server card state
      setMistakes((prev) => prev.map((m) => (m.id === mistakeId ? serverCard : m)));
      if (reQueued) {
        setImmersiveQueue((prev) => prev.map((m) => (m.id === mistakeId ? serverCard : m)));
      }

      if (res.reviewLog?.id && res.previousSnapshot) {
        setLastUndoableReview({
          mistakeId,
          originalMistake: targetCard,
          rating,
          reviewLogId: res.reviewLog.id,
          previousSnapshot: res.previousSnapshot,
          fromImmersive,
          reQueued,
          wasInDueQueue,
          elapsedMs,
        });
      }

      void onRefresh?.();
    } catch (err) {
      // Rollback optimistic changes on error
      setMistakes(prevMistakes);
      setDueSummary(prevDueSummary);
      setReviewStats(prevStats);
      setImmersiveQueue(prevImmersiveQueue);
      setImmersiveCompleted(prevImmersiveCompleted);
      setImmersiveRevealed(prevImmersiveRevealed);
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setReviewingId(null);
    }
  }

  const undoingReviewRef = useRef(false);
  const handleUndoLastReview = useCallback(async () => {
    if (!lastUndoableReview || undoingReview || undoingReviewRef.current) return;
    undoingReviewRef.current = true;
    setUndoingReview(true);
    setError(null);
    const rec = lastUndoableReview;
    toast.dismiss("mistake-fsrs-undo");
    try {
      const res = await undoStudentMistakeReview(rec.mistakeId, {
        reviewLogId: rec.reviewLogId,
        previousSnapshot: rec.previousSnapshot,
      });
      const restored = res.mistake ?? rec.originalMistake;

      setMistakes((prev) => {
        const exists = prev.some((m) => m.id === restored.id);
        if (exists) {
          return prev.map((m) => (m.id === restored.id ? restored : m));
        }
        return [restored, ...prev];
      });
      setDueSummary((prev) =>
        applyDueSummaryAfterUndo(prev, {
          restored,
          reQueued: rec.reQueued,
          wasInDueQueue: rec.wasInDueQueue,
        }),
      );
      setReviewStats((prev) => applyStatsDelta(prev, rec.rating, -1, rec.elapsedMs));
      if (immersiveMode || rec.fromImmersive) {
        setImmersiveQueue((prev) => [restored, ...prev.filter((m) => m.id !== restored.id)]);
        setImmersiveRevealed(false);
        if (!rec.reQueued) {
          setImmersiveCompleted((c) => Math.max(0, c - 1));
        }
      }
      setRevealedIds((prev) => ({ ...prev, [restored.id]: false }));
      setLastUndoableReview(null);
      setNotice(
        locale === "en"
          ? "Last rating undone — card restored to queue."
          : "已撤回上一步自评，该错题已放回待复习队列首位。",
      );
      void onRefresh?.();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      undoingReviewRef.current = false;
      setUndoingReview(false);
    }
  }, [immersiveMode, lastUndoableReview, locale, onRefresh, t, undoingReview]);

  const handleUndoLastReviewRef = useRef(handleUndoLastReview);
  handleUndoLastReviewRef.current = handleUndoLastReview;

  // Global Sonner toast for single-step FSRS review undo (theme-synced via SonnerToaster)
  useEffect(() => {
    if (!lastUndoableReview) {
      toast.dismiss("mistake-fsrs-undo");
      return;
    }
    const targetReviewLogId = lastUndoableReview.reviewLogId;
    toast(locale === "en" ? "Review recorded." : "已记录本次复习自评。", {
      id: "mistake-fsrs-undo",
      duration: 8000,
      action: {
        label: undoingReview
          ? locale === "en"
            ? "Undoing..."
            : "撤回中..."
          : locale === "en"
            ? "Undo (Ctrl+Z)"
            : "撤回 (Ctrl+Z)",
        onClick: () => {
          void handleUndoLastReviewRef.current();
        },
      },
      onDismiss: () => {
        setLastUndoableReview((prev) =>
          prev?.reviewLogId === targetReviewLogId ? null : prev,
        );
      },
    });
  }, [lastUndoableReview, locale, undoingReview]);

  useEffect(() => {
    return () => {
      toast.dismiss("mistake-fsrs-undo");
    };
  }, []);

  // Global Ctrl+Z / Cmd+Z shortcut when an undoable FSRS review is active outside immersive mode
  useEffect(() => {
    if (immersiveMode || !lastUndoableReview || editingMistake || photoModalOpen) return;
    function handleUndoKeyDown(e: KeyboardEvent) {
      if (isEditableFocusTarget(document.activeElement)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        if (!undoingReview && !undoingReviewRef.current) {
          e.preventDefault();
          void handleUndoLastReviewRef.current();
        }
      }
    }
    window.addEventListener("keydown", handleUndoKeyDown);
    return () => window.removeEventListener("keydown", handleUndoKeyDown);
  }, [editingMistake, immersiveMode, lastUndoableReview, photoModalOpen, undoingReview]);

  // Keyboard shortcuts for immersive single-card review mode (with input focus protection)
  useEffect(() => {
    if (!immersiveMode || editingMistake || photoModalOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (isEditableFocusTarget(document.activeElement)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        exitImmersiveReview();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        if (lastUndoableReview && !undoingReview) {
          e.preventDefault();
          void handleUndoLastReview();
        }
        return;
      }
      const card = immersiveQueue[0];
      if (!card || reviewingId === card.id) return;
      if (!immersiveRevealed && (e.code === "Space" || e.key === "Enter")) {
        e.preventDefault();
        setImmersiveRevealed(true);
        return;
      }
      if (immersiveRevealed && (e.key === "1" || e.key === "2" || e.key === "3" || e.key === "4")) {
        e.preventDefault();
        const rating = Number(e.key) as FsrsRating;
        void mistakeHandlersRef.current.handleFsrsReview(card.id, rating, { fromImmersive: true });
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    editingMistake,
    exitImmersiveReview,
    handleUndoLastReview,
    immersiveMode,
    immersiveQueue,
    immersiveRevealed,
    lastUndoableReview,
    photoModalOpen,
    reviewingId,
    undoingReview,
  ]);

  function openEditModal(mst: MistakeNotebookItem) {
    setEditingMistake(mst);
    setEditImagePreviewUrl(null);
    setEditVisionError(null);
    setEditForm({
      subject: mst.subject,
      knowledgePoint: mst.knowledgePoint,
      questionText: mst.questionText,
      studentAnswer: mst.studentAnswer,
      correctAnswer: mst.correctAnswer,
      errorReason: mst.errorReason,
      difficulty: mst.difficulty,
      notes: mst.notes,
      textbookId: mst.textbookId ?? null,
      chapterId: mst.chapterId ?? null,
      imageKey: mst.imageKey ?? null,
    });
  }

  async function handleSaveEdit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editingMistake) return;
    setSavingEdit(true);
    setError(null);
    try {
      const res = await updateStudentMistake(editingMistake.id, {
        subject: editForm.subject.trim(),
        knowledgePoint: editForm.knowledgePoint.trim(),
        questionText: editForm.questionText.trim(),
        studentAnswer: editForm.studentAnswer.trim(),
        correctAnswer: editForm.correctAnswer.trim(),
        errorReason: editForm.errorReason.trim(),
        difficulty: editForm.difficulty,
        notes: editForm.notes.trim(),
        textbookId: editForm.textbookId ?? "",
        chapterId: editForm.chapterId ?? "",
        imageKey: editForm.imageKey,
      });
      if (res.mistake) {
        setImmersiveQueue((prev) => syncMistakeItemInList(prev, res.mistake));
      }
      setEditingMistake(null);
      setNotice(locale === "en" ? "Mistake updated." : "错题已更新保存。");
      await loadData();
      void onRefresh?.();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setSavingEdit(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useAgentWorkspaceRefresh(["mistakes"], () => {
    void loadData();
    void onRefresh?.();
  });

  const allRevealed =
    mistakes.length > 0 && mistakes.every((m) => Boolean(revealedIds[m.id]));

  function toggleRevealAll() {
    if (allRevealed) {
      setRevealedIds({});
    } else {
      const next: Record<string, boolean> = {};
      for (const m of mistakes) {
        next[m.id] = true;
      }
      setRevealedIds(next);
    }
  }

  function restorePracticeSession(ps: StudentPracticeSession) {
    setActivePractice(ps);
    setPracticeDegradation(
      ps.aiProvider === "mock"
        ? { degraded: true, provider: ps.aiProvider, model: ps.aiModel ?? undefined }
        : null,
    );
    const restored: Record<string, string> = {};
    for (const ans of ps.answers ?? []) {
      restored[ans.questionId] = ans.studentAnswer;
    }
    setPracticeAnswers(restored);
    setRevealedHints({});
  }

  async function handleCreateMistake(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!subject.trim() || !knowledgePoint.trim() || !questionText.trim()) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await createStudentMistake({
        textbookId: textbookId || null,
        chapterId: chapterId || null,
        subject: subject.trim(),
        knowledgePoint: knowledgePoint.trim(),
        questionText: questionText.trim(),
        studentAnswer: studentAnswer.trim(),
        correctAnswer: correctAnswer.trim(),
        errorReason: errorReason.trim(),
        difficulty,
        notes: notes.trim(),
        imageKey: imageKey || null,
      });
      setSubject("");
      setKnowledgePoint("");
      setTextbookId(null);
      setChapterId(null);
      setQuestionText("");
      setStudentAnswer("");
      setCorrectAnswer("");
      setErrorReason("");
      setNotes("");
      setImageKey(null);
      setImagePreviewUrl(null);
      setVisionError(null);
      setShowCreateForm(false);
      await loadData();
      void onRefresh?.();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setSaving(false);
    }
  }

  async function handleImportSubmission(submissionId: string) {
    setImportingSubId(submissionId);
    setError(null);
    setNotice(null);
    try {
      const res = await importMistakeFromSubmission({ submissionId });
      setNotice(
        resolveImportSubmissionNotice(res, locale, {
          importDuplicateNotice: t.student.importDuplicateNotice,
          importSplitNotice: t.student.importSplitNotice,
          mistakeImportedSuccess: t.student.mistakeImportedSuccess,
        }),
      );
      await loadData();
      void onRefresh?.();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setImportingSubId(null);
    }
  }

  async function handleUpdateMastery(id: string, masteryStatus: MistakeMasteryStatus) {
    try {
      await updateStudentMistake(id, { masteryStatus });
      await loadData();
      void onRefresh?.();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    }
  }

  async function handleDeleteMistake(id: string) {
    const ok = await confirm({
      title: t.confirm.deleteMistakeTitle,
      description: t.confirm.deleteMistakeDesc,
      variant: "danger",
    });
    if (!ok) return;
    try {
      await deleteStudentMistake(id);
      await loadData();
      void onRefresh?.();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    }
  }

  async function handleGeneratePractice(mistake: MistakeNotebookItem) {
    setGeneratingForId(mistake.id);
    setError(null);
    setNotice(null);
    try {
      const providerCfg = getActiveProviderRequestConfig(aiSettings);
      const res = await generateMistakePractice(mistake.id, {
        ...providerCfg,
        locale,
        questionCount: 3,
        textbookId: mistake.textbookId ?? undefined,
        chapterId: mistake.chapterId ?? undefined,
      });
      setActivePractice(res.session);
      setPracticeDegradation(extractAIDegradation(res));
      setPracticeAnswers({});
      setRevealedHints({});
      setPracticeFsrsFeedback(null);
      setReflowedQuestionIds({});
      await loadData();
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, t.ai.errorMessage);
      setError(info.message);
      setErrorInfo(info);
    } finally {
      setGeneratingForId(null);
    }
  }

  async function handleSubmitPractice() {
    if (!activePractice || submittingPractice) return;
    setSubmittingPractice(true);
    setError(null);
    setErrorInfo(null);
    try {
      const payload = activePractice.questions.map((q) => ({
        questionId: q.id,
        answer: (practiceAnswers[q.id] ?? "").trim(),
      }));
      const providerCfg = getActiveProviderRequestConfig(aiSettings);
      const res = await submitPracticeAnswers(activePractice.id, payload, {
        ...providerCfg,
        locale,
      });
      restorePracticeSession(res.session);
      if (res.updatedMistake) {
        const updated = res.updatedMistake;
        const dueMs = updated.fsrs?.dueAt
          ? Math.max(60000, new Date(updated.fsrs.dueAt).getTime() - Date.now())
          : 60000;
        const intervalLabel = formatIntervalLabel(Math.round(dueMs / 60000), locale);
        setPracticeFsrsFeedback({
          masteryStatus: updated.masteryStatus,
          intervalLabel,
          reps: updated.fsrs?.reps ?? updated.practiceCount,
        });
        setMistakes((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
        setNotice(
          locale === "en"
            ? `Practice graded! Linked mistake review schedule updated (next review in ${intervalLabel}).`
            : `变式练习已批改！关联错题复习计划已更新（下次复习间隔 ${intervalLabel}）。`,
        );
      }
      const [dRes, statsRes] = await Promise.all([
        listDueStudentMistakes().catch(() => null),
        getStudentMistakeReviewStats().catch(() => null),
      ]);
      if (dRes) {
        setDueSummary(dRes);
        if (dRes.stats) {
          setReviewStats(dRes.stats);
        }
      }
      if (statsRes) {
        setReviewStats(statsRes);
      }
      void onRefresh?.();
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t);
      setError(info.message);
      setErrorInfo(info);
    } finally {
      setSubmittingPractice(false);
    }
  }

  const handleReflowVariantToMistakes = useCallback(
    async (question: PracticeQuestion, result: PracticeAnswerResult) => {
      if (!activePractice || reflowingQuestionId || reflowedQuestionIds[question.id]) return;
      setReflowingQuestionId(question.id);
      setError(null);
      try {
        const res = await createStudentMistake({
          subject: activePractice.subject,
          knowledgePoint: activePractice.knowledgePoint,
          textbookId: activePractice.textbookId ?? null,
          chapterId: activePractice.chapterId ?? null,
          questionText: question.prompt,
          studentAnswer: result.studentAnswer,
          correctAnswer: question.referenceAnswer,
          errorReason: serializeErrorReason(
            ["思路卡壳"],
            locale === "en" ? "Missed during variant practice" : "举一反三变式练习答错",
          ),
          difficulty: "medium",
          notes: question.explanation,
        });
        setReflowedQuestionIds((prev) => ({ ...prev, [question.id]: true }));
        setMistakes((prev) => [res.mistake, ...prev]);
        setNotice(
          locale === "en"
            ? "Variant question added to your Mistake Notebook."
            : "该变式错题已一键收入错题本并加入智能复习队列。",
        );
        void onRefresh?.();
      } catch (err) {
        setError(getLocalizedErrorMessage(err, t));
      } finally {
        setReflowingQuestionId(null);
      }
    },
    [activePractice, locale, onRefresh, reflowedQuestionIds, reflowingQuestionId, t],
  );

  const gradedAssignments = assignments.filter(
    (a) => a.submissionStatus === "graded" && a.submissionId,
  );

  const masteryStyle: Record<MistakeMasteryStatus, string> = {
    unmastered: "bg-rose-100 text-rose-700",
    reviewing: "bg-amber-100 text-amber-800",
    mastered: "bg-emerald-100 text-emerald-700",
  };

  const mistakeHandlersRef = useRef({
    handleUpdateMastery,
    handleFsrsReview,
    handleGeneratePractice,
    openEditModal,
    handleDeleteMistake,
    onStartTutor,
  });
  mistakeHandlersRef.current = {
    handleUpdateMastery,
    handleFsrsReview,
    handleGeneratePractice,
    openEditModal,
    handleDeleteMistake,
    onStartTutor,
  };

  const handlePracticeAnswerChange = useCallback((questionId: string, value: string) => {
    setPracticeAnswers((prev) => ({ ...prev, [questionId]: value }));
  }, []);

  const handleTogglePracticeHint = useCallback((questionId: string) => {
    setRevealedHints((prev) => ({ ...prev, [questionId]: !prev[questionId] }));
  }, []);

  const handleSetMistakeRevealed = useCallback((id: string, revealed: boolean) => {
    if (revealed) {
      gridRevealTimestampsRef.current[id] = Date.now();
    }
    setRevealedIds((prev) => ({ ...prev, [id]: revealed }));
  }, []);

  const handleCardUpdateMastery = useCallback((id: string, status: MistakeMasteryStatus) => {
    void mistakeHandlersRef.current.handleUpdateMastery(id, status);
  }, []);

  const handleCardFsrsReview = useCallback((id: string, rating: FsrsRating) => {
    void mistakeHandlersRef.current.handleFsrsReview(id, rating);
  }, []);

  const handleCardGeneratePractice = useCallback((mst: MistakeNotebookItem) => {
    void mistakeHandlersRef.current.handleGeneratePractice(mst);
  }, []);

  const handleCardStartTutor = useCallback((mst: MistakeNotebookItem) => {
    mistakeHandlersRef.current.onStartTutor({
      subject: mst.subject,
      mistakeId: mst.id,
      textbookId: mst.textbookId ?? undefined,
      chapterId: mst.chapterId ?? undefined,
      knowledgePoint: mst.knowledgePoint,
    });
  }, []);

  const handleCardEdit = useCallback((mst: MistakeNotebookItem) => {
    mistakeHandlersRef.current.openEditModal(mst);
  }, []);

  const handleCardDelete = useCallback((id: string) => {
    void mistakeHandlersRef.current.handleDeleteMistake(id);
  }, []);

  const mistakeCardLabels = useMemo(
    () => ({
      masteryUnmastered: t.student.masteryUnmastered,
      masteryReviewing: t.student.masteryReviewing,
      masteryMastered: t.student.masteryMastered,
      flipPromptHint: t.student.flipPromptHint,
      flipRevealBtn: t.student.flipRevealBtn,
      mistakeStudentAnswerLabel: t.student.mistakeStudentAnswerLabel,
      mistakeCorrectAnswerLabel: t.student.mistakeCorrectAnswerLabel,
      mistakeErrorReasonLabel: t.student.mistakeErrorReasonLabel,
      mistakeNotesLabel: t.student.mistakeNotesLabel,
      flipHideBtn: t.student.flipHideBtn,
      practiceCountLabel: t.student.practiceCountLabel,
      generatingPractice: t.student.generatingPractice,
      generatePracticeBtn: t.student.generatePracticeBtn,
      askTutorBtn: t.student.askTutorBtn,
      deleteMistakeBtn: t.student.deleteMistakeBtn,
    }),
    [t.student],
  );

  const hasActiveMistakeFilters = Boolean(
    searchQuery.trim() ||
      subjectFilter !== "all" ||
      difficultyFilter !== "all" ||
      masteryFilter !== "all",
  );
  const showFiltersAndImport = showFocusFilters;

  return (
    <div className={immersiveMode || focusMode ? "space-y-4" : "space-y-6"}>
      <AiPrefillBanner
        appliedDraft={mistakeDraftConsumer.appliedDraft}
        canUndo={mistakeDraftConsumer.canUndo}
        onUndo={mistakeDraftConsumer.undoDraft}
        onDismiss={mistakeDraftConsumer.dismissBanner}
      />
      {/* Header & Controls (collapsed completely during immersive single-card review so 1280x800 fits card + 1-4 rating above the fold) */}
      {!immersiveMode && (
      <section
        data-testid="mistake-toolbar-section"
        className={`rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xs ${
          focusMode ? "p-3.5" : "p-5"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <BookMarked className="h-5 w-5 text-[var(--role-primary)]" />
            <div>
              <h2 className="text-base font-semibold text-[var(--ink-primary)]">{t.student.mistakesTitle}</h2>
              {!focusMode && (
                <p className="text-xs text-[var(--ink-muted)]">{t.student.mistakesSubtitle}</p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 print-hidden">
            <button
              type="button"
              data-testid="mistake-focus-filter-toggle"
              aria-expanded={showFocusFilters}
              onClick={() => setShowFocusFilters((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                showFocusFilters || hasActiveMistakeFilters
                  ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                  : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {showFocusFilters
                ? locale === "en"
                  ? "Hide Filters"
                  : "收起筛选"
                : locale === "en"
                  ? "Filters & Import"
                  : "筛选与导入"}
              {hasActiveMistakeFilters && !showFocusFilters && (
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--role-primary)]" />
              )}
            </button>
            {mistakes.length > 0 && !focusMode && (
              <>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)]"
                >
                  <Printer className="h-3.5 w-3.5" />
                  {locale === "en" ? "Print Blank Worksheet" : "打印无答案重做卷"}
                </button>
                <button
                  type="button"
                  onClick={toggleRevealAll}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100"
                >
                  {allRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  {allRevealed ? t.student.collapseAllAnswersBtn : t.student.expandAllAnswersBtn}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setPhotoModalTarget("create");
                setPhotoModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-2 text-xs font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
            >
              <Camera className="h-3.5 w-3.5" />
              {locale === "en" ? "Photo Capture" : "拍照录题"}
            </button>
            <button
              type="button"
              onClick={() => setShowCreateForm((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)]"
            >
              <Plus className="h-4 w-4" />
              {t.student.addMistakeBtn}
            </button>
          </div>
        </div>

        {/* Compact Review Stats Bar */}
        {!focusMode && (
        <div className="mt-3.5 flex flex-wrap items-center gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs print-hidden">
          <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 tabular-nums">
            <CheckCircle2 className="h-3.5 w-3.5" />
            {locale === "en"
              ? `Reviewed today: ${reviewStats.reviewedToday}`
              : `今日已复习 ${reviewStats.reviewedToday} 题`}
          </span>
          <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
          <span className="inline-flex items-center gap-1 font-semibold text-[var(--tone-warning-ink)] tabular-nums">
            <Flame className="h-3.5 w-3.5" />
            {locale === "en"
              ? `Streak: ${reviewStats.streakDays}d`
              : `连续复习 ${reviewStats.streakDays} 天`}
          </span>
          {reviewStats.avgElapsedMsToday > 0 && (
            <>
              <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
              <span className="inline-flex items-center gap-1 text-[var(--ink-secondary)] tabular-nums">
                <Clock className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                {locale === "en"
                  ? `Avg: ${formatElapsedDuration(reviewStats.avgElapsedMsToday, locale)}`
                  : `平均耗时 ${formatElapsedDuration(reviewStats.avgElapsedMsToday, locale)}`}
              </span>
            </>
          )}
        </div>
        )}

        {/* Due Review Queue Tab + Immersive Review CTA + Multi-Dimensional Filters */}
        <div className={`${focusMode ? "mt-2.5 pt-2.5" : "mt-3.5 pt-3.5"} flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--surface-border)] print-hidden`}>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={viewMode === "all" && !immersiveMode}
              onClick={() => {
                exitImmersiveReview();
                setViewMode("all");
              }}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                viewMode === "all" && !immersiveMode
                  ? "bg-[var(--role-primary)] text-white shadow-2xs"
                  : "border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {locale === "en" ? "All Mistakes" : "全部错题"}
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "due" && !immersiveMode}
              onClick={() => {
                exitImmersiveReview();
                setViewMode("due");
              }}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                viewMode === "due" && !immersiveMode
                  ? "bg-[var(--role-primary)] text-white shadow-2xs"
                  : "border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)] hover:opacity-90"
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              {locale === "en" ? "Today's Smart Review" : "今日到期复习"}
              <span className="rounded-full bg-white/25 px-1.5 py-0.5 text-xs font-bold">
                {dueCount}
              </span>
            </button>
            <button
              type="button"
              disabled={dueCount === 0 && !immersiveMode}
              onClick={() => {
                if (immersiveMode) {
                  exitImmersiveReview();
                } else {
                  startImmersiveReview();
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-[var(--role-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {locale === "en" ? "Start Immersive Review" : "开始沉浸复习"}
            </button>
          </div>

          {showFiltersAndImport && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--ink-muted)]" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={locale === "en" ? "Search keyword..." : "搜索知识点/题干..."}
                className="w-40 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] py-1.5 pl-8 pr-2.5 text-xs focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
            <select
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)]"
            >
              <option value="all">{locale === "en" ? "All Subjects" : "全部学科"}</option>
              {subjectOptions.map((s) => (
                <option key={s} value={s}>
                  {localizeSubjectName(s, locale)}
                </option>
              ))}
            </select>
            <select
              value={difficultyFilter}
              onChange={(e) => setDifficultyFilter(e.target.value)}
              className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)]"
            >
              <option value="all">{locale === "en" ? "All Difficulty" : "全部难度"}</option>
              <option value="easy">{t.student.diffEasy}</option>
              <option value="medium">{t.student.diffMedium}</option>
              <option value="hard">{t.student.diffHard}</option>
            </select>
          </div>
          )}
        </div>

        {/* Mastery Filters */}
        {showFiltersAndImport && (
        <div className="mt-3 flex flex-wrap gap-1.5 print-hidden">
          {(
            [
              ["all", t.student.filterAll],
              ["unmastered", t.student.masteryUnmastered],
              ["reviewing", t.student.masteryReviewing],
              ["mastered", t.student.masteryMastered],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setMasteryFilter(key)}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                masteryFilter === key
                  ? "bg-[var(--role-primary)] text-white"
                  : "bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        )}

        {/* One-Click Import from Graded Submissions */}
        {showFiltersAndImport && gradedAssignments.length > 0 && (
          <div className="mt-4 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3.5">
            <p className="text-xs font-semibold text-[var(--ink-secondary)]">
              {t.student.importFromGradedTitle}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {gradedAssignments.map((asg) => {
                const alreadyImported = (asg.importedMistakeCount ?? 0) > 0;
                return (
                  <button
                    key={asg.submissionId}
                    type="button"
                    disabled={importingSubId === asg.submissionId}
                    onClick={() => void handleImportSubmission(asg.submissionId!)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
                      alreadyImported
                        ? "border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100/70"
                        : "border-amber-200 bg-[var(--surface-card)] text-amber-800 hover:bg-amber-50"
                    }`}
                  >
                    <span>
                      {pick(asg.titleZh, asg.titleEn)} ({asg.score}/{asg.maxScore})
                    </span>
                    <span className="font-semibold">
                      ·{" "}
                      {importingSubId === asg.submissionId
                        ? t.student.importingMistake
                        : alreadyImported
                          ? t.student.alreadyImportedBadge
                          : t.student.importMistakeBtn}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {notice && (
          <p className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
            <CheckCircle2 className="h-4 w-4" />
            {notice}
          </p>
        )}
        {error && (
          <InlineErrorAlert
            message={error}
            errorCode={errorInfo?.code}
            requestId={errorInfo?.requestId}
            dismissLabel={t.common.dismiss}
            onDismiss={() => {
              setError(null);
              setErrorInfo(null);
            }}
            className="mt-3"
          />
        )}

        {/* Manual Mistake Entry Form */}
        {showCreateForm && (
          <form
            onSubmit={handleCreateMistake}
            className="mt-4 grid gap-3 rounded-xl border border-emerald-200 bg-emerald-50/30 p-4 sm:grid-cols-2"
          >
            <div className="sm:col-span-2">
              {!(imagePreviewUrl || imageKey) && (
                <div className="mb-2">
                  <FileUploadDropzone
                    category="mistake-photos"
                    scopeId="self"
                    compact
                    label={locale === "en" ? "Drop or choose mistake photo" : "拖拽或选择错题照片上传"}
                    onError={(msg) => setError(msg)}
                    onUploaded={({ object, file }) => {
                      setImageKey(object.key);
                      setError(null);
                      const reader = new FileReader();
                      reader.onload = () => {
                        if (typeof reader.result === "string") {
                          setImagePreviewUrl(reader.result);
                          void runPhotoRecognition("create", reader.result, object.key);
                        }
                      };
                      reader.readAsDataURL(file);
                    }}
                  />
                </div>
              )}
              {(imagePreviewUrl || imageKey) && (
                <div className="mb-2 flex flex-wrap items-center gap-3 rounded-xl border border-[var(--role-border)] bg-[var(--surface-card)] p-2.5">
                  <img
                    src={imagePreviewUrl || buildStorageDownloadUrl(imageKey!, "inline")}
                    alt="mistake preview"
                    className="h-16 w-24 rounded-lg border border-[var(--surface-border)] object-cover"
                  />
                  <div className="min-w-0 flex-1 text-xs">
                    <p className="font-semibold text-[var(--ink-primary)]">
                      {recognizingPhoto
                        ? locale === "en"
                          ? "Recognizing question via Vision AI..."
                          : "正在调用多模态识别题目..."
                        : locale === "en"
                          ? "Enhanced mistake photo attached"
                          : "已附加去阴影增强错题照片"}
                    </p>
                    {visionError && (
                      <InlineErrorAlert
                        message={visionError}
                        errorCode={visionErrorInfo?.code}
                        requestId={visionErrorInfo?.requestId}
                        dismissLabel={t.common.dismiss}
                        onDismiss={() => {
                          setVisionError(null);
                          setVisionErrorInfo(null);
                        }}
                        className="mt-1.5"
                      />
                    )}
                    <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
                      {imagePreviewUrl && (
                        <button
                          type="button"
                          disabled={recognizingPhoto}
                          onClick={() => void runPhotoRecognition("create", imagePreviewUrl, imageKey)}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)] disabled:opacity-50"
                        >
                          {recognizingPhoto ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3 w-3" />
                          )}
                          {locale === "en" ? "Retry Recognition" : "重新识别"}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setImageKey(null);
                          setImagePreviewUrl(null);
                          setVisionError(null);
                        }}
                        className="text-xs font-medium text-rose-600 hover:underline"
                      >
                        {locale === "en" ? "Remove photo" : "移除照片"}
                      </button>
                    </div>
                  </div>
                </div>
              )}
              <TextbookChapterSelector
                compact
                textbookId={textbookId}
                chapterId={chapterId}
                onChange={({ textbookId: nextTbId, chapterId: nextChId, textbook, chapter }) => {
                  setTextbookId(nextTbId);
                  setChapterId(nextChId);
                  if (textbook) {
                    setSubject(locale === "en" ? textbook.subjectEn : textbook.subjectZh);
                  }
                  if (chapter) {
                    setKnowledgePoint(
                      chapter.keyPoints[0] ??
                        (locale === "en" ? chapter.titleEn : chapter.titleZh),
                    );
                  }
                }}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                {t.student.mistakeSubjectLabel}
              </label>
              <input
                type="text"
                required
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={t.student.mistakeSubjectPlaceholder}
                className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                {t.student.mistakeKnowledgePointLabel}
              </label>
              <input
                type="text"
                required
                value={knowledgePoint}
                onChange={(e) => setKnowledgePoint(e.target.value)}
                placeholder={t.student.mistakeKnowledgePointPlaceholder}
                className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                {t.student.mistakeQuestionLabel}
              </label>
              <textarea
                rows={2}
                required
                value={questionText}
                onChange={(e) => setQuestionText(e.target.value)}
                placeholder={t.student.mistakeQuestionPlaceholder}
                className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                {t.student.mistakeStudentAnswerLabel}
              </label>
              <input
                type="text"
                value={studentAnswer}
                onChange={(e) => setStudentAnswer(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                {t.student.mistakeCorrectAnswerLabel}
              </label>
              <input
                type="text"
                value={correctAnswer}
                onChange={(e) => setCorrectAnswer(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                {t.student.mistakeErrorReasonLabel}
              </label>
              <ErrorReasonChipPicker
                value={errorReason}
                locale={locale}
                diagnosing={diagnosingCreate}
                canDiagnose={Boolean(questionText.trim())}
                onChange={setErrorReason}
                onDiagnose={() => void handleAIDiagnoseErrorReason("create")}
              />
              <input
                type="text"
                value={errorReason}
                onChange={(e) => setErrorReason(e.target.value)}
                placeholder={
                  locale === "en"
                    ? "Select preset tags above or enter custom error reason..."
                    : "可点选上方高频错因标签，或直接补充具体错因..."
                }
                className="mt-1.5 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                {t.student.mistakeDifficultyLabel}
              </label>
              <select
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value as MistakeDifficulty)}
                className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              >
                <option value="easy">{t.student.diffEasy}</option>
                <option value="medium">{t.student.diffMedium}</option>
                <option value="hard">{t.student.diffHard}</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                {t.student.mistakeNotesLabel}
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
            <div className="flex justify-end gap-2 sm:col-span-2">
              <button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-[var(--role-primary-ink)] hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
              >
                {saving ? t.common.saving : t.common.save}
              </button>
            </div>
          </form>
        )}
      </section>
      )}

      {/* In-Place Contextual AI: Mistake Root-Cause Diagnosis & Variation Generation */}
      <InlineContextualAgentBar
        slotId="student-mistakes-ai"
        role="student"
        compact
        socraticGuardrail
        title={
          locale === "en"
            ? "AI Mistake Diagnosis & Variation Practice"
            : "错题本 · 原位 AI 错因诊断与变式题生成"
        }
        subtitle={
          locale === "en"
            ? "Analyze why mistakes happen and generate targeted variation questions right here"
            : "结合当前错题记录，就地诊断深层错因、生成举一反三变式题并引导独立订正"
        }
        actions={[
          {
            id: "diagnose-root-cause",
            label: locale === "en" ? "AI Root-Cause Diagnosis" : "AI 深度错因诊断",
            prompt:
              locale === "en"
                ? "Analyze the recurring root causes across my recent mistakes (concept gap vs calculation vs reading) and ask me 1 diagnostic question."
                : "请帮我诊断近期错题背后的深层根因（概念漏洞/审题偏差/计算失误），并用 1 个苏格拉底问题引导我定位薄弱环节。",
          },
          {
            id: "generate-variation",
            label: locale === "en" ? "Generate Variation Problem" : "生成举一反三变式题",
            prompt:
              locale === "en"
                ? "Generate 1 targeted variation practice question based on my current mistake notebook focus, and give only a starting hint (no direct answer)."
                : "请根据我当前错题本的薄弱知识点，生成 1 道高质量举一反三变式题，只提供起步思路提示，不要直接给答案。",
          },
          {
            id: "review-strategy",
            label: locale === "en" ? "Spaced Review Tips" : "错题巩固复盘策略",
            prompt:
              locale === "en"
                ? "Give me a concise 3-step self-explanation checklist to make sure I truly mastered a mistake."
                : "请给我一份 3 步费曼自查清单，帮我在复习错题时确认自己真正掌握而不仅是记住答案。",
          },
        ]}
        testId="student-mistakes-inline-ai"
      />

      {/* Active AI "举一反三" Practice Session Runner */}
      {activePractice && (
        <section className="rounded-2xl border-2 border-emerald-200 bg-[var(--surface-card)] p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--surface-border-subtle)] pb-3">
            <div>
              <span className="inline-flex items-center gap-1 rounded-full bg-teal-100 px-2.5 py-0.5 text-xs font-semibold text-teal-800">
                <Sparkles className="h-3 w-3" />
                {t.student.practicePanelTitle}
              </span>
              <h3 className="mt-1 text-base font-bold text-[var(--ink-primary)]">{activePractice.title}</h3>
            </div>
            {activePractice.status === "completed" && typeof activePractice.score === "number" && (
              <span className="rounded-xl bg-emerald-100 px-3 py-1.5 text-sm font-bold text-emerald-800 tabular-nums">
                {t.student.practiceScoreLabel}: {activePractice.score}/{activePractice.maxScore}
              </span>
            )}
          </div>

          <AIFallbackBanner
            degraded={practiceDegradation?.degraded}
            reason={practiceDegradation?.reason}
            provider={practiceDegradation?.provider}
            model={practiceDegradation?.model}
            className="mt-3"
          />

          {activePractice.status === "completed" && practiceFsrsFeedback && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/80 px-3.5 py-2.5 text-xs text-[var(--role-soft-ink)]">
              <div className="flex flex-wrap items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-[var(--role-soft-ink)]" />
                <span className="font-semibold">
                  {locale === "en"
                    ? "Linked mistake review schedule updated!"
                    : "关联错题掌握度与复习计划已同步更新："}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-semibold ${masteryStyle[practiceFsrsFeedback.masteryStatus]}`}
                >
                  {practiceFsrsFeedback.masteryStatus === "mastered"
                    ? t.student.masteryMastered
                    : practiceFsrsFeedback.masteryStatus === "reviewing"
                      ? t.student.masteryReviewing
                      : t.student.masteryUnmastered}
                </span>
              </div>
              <span className="font-semibold text-[var(--role-soft-ink)] tabular-nums">
                {locale === "en"
                  ? `Next review: ${practiceFsrsFeedback.intervalLabel}`
                  : `下次复习间隔：${practiceFsrsFeedback.intervalLabel}`}
              </span>
            </div>
          )}

          <div className="mt-4 space-y-4">
            {activePractice.questions.map((q, idx) => {
              const result = activePractice.answers.find((a) => a.questionId === q.id);
              const showHint = Boolean(revealedHints[q.id]);
              const currentAnswer = practiceAnswers[q.id] ?? result?.studentAnswer ?? "";
              return (
                <PracticeQuestionCard
                  key={q.id}
                  question={q}
                  index={idx}
                  locale={locale}
                  isCompleted={activePractice.status === "completed"}
                  currentAnswer={currentAnswer}
                  showHint={showHint}
                  result={result}
                  isReflowing={reflowingQuestionId === q.id}
                  isReflowed={Boolean(reflowedQuestionIds[q.id])}
                  pointsUnit={t.teacher.asgPointsUnit}
                  quizAnswerPlaceholder={t.student.quizAnswerPlaceholder}
                  practiceHideHintBtn={t.student.practiceHideHintBtn}
                  practiceHintBtn={t.student.practiceHintBtn}
                  practiceCorrectBadge={t.student.practiceCorrectBadge}
                  practiceReviewBadge={t.student.practiceReviewBadge}
                  practiceReferenceLabel={t.student.practiceReferenceLabel}
                  practiceExplanationLabel={t.student.practiceExplanationLabel}
                  onChangeAnswer={handlePracticeAnswerChange}
                  onToggleHint={handleTogglePracticeHint}
                  onReflowToMistakes={handleReflowVariantToMistakes}
                />
              );
            })}
          </div>

          {activePractice.status === "in_progress" && (
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                disabled={submittingPractice}
                onClick={() => void handleSubmitPractice()}
                className="btn-3d-emerald rounded-xl px-5 py-2.5 text-xs font-semibold text-white disabled:opacity-50"
              >
                {submittingPractice ? t.student.practiceSubmitting : t.student.practiceSubmitBtn}
              </button>
            </div>
          )}
        </section>
      )}

      {/* Mistake Active-Recall Flip Cards or Immersive Single-Card Review */}
      {immersiveMode ? (
        currentImmersiveCard ? (
          <ImmersiveReviewCard
            mistake={currentImmersiveCard}
            locale={locale}
            currentIndex={immersiveCompleted}
            totalCount={Math.max(immersiveTotal, immersiveCompleted + immersiveQueue.length)}
            isRevealed={immersiveRevealed}
            isReviewing={reviewingId === currentImmersiveCard.id}
            textbookLabel={[
              currentImmersiveCard.textbookTitle
                ? pick(currentImmersiveCard.textbookTitle, currentImmersiveCard.textbookTitleEn)
                : null,
              currentImmersiveCard.chapterTitle
                ? pick(currentImmersiveCard.chapterTitle, currentImmersiveCard.chapterTitleEn)
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            labels={mistakeCardLabels}
            onReveal={() => setImmersiveRevealed(true)}
            onRate={(rating) =>
              void handleFsrsReview(currentImmersiveCard.id, rating, { fromImmersive: true })
            }
            onEdit={openEditModal}
            onExit={exitImmersiveReview}
          />
        ) : (
          <ReviewClearedCelebration
            locale={locale}
            stats={reviewStats}
            canStartPractice={Boolean(lastReviewedMistake || mistakes[0]) || (dueSummary?.totalCount ?? 0) > 0}
            onBackToAll={() => {
              exitImmersiveReview();
              setViewMode("all");
            }}
            onStartPractice={() => {
              const target = lastReviewedMistake ?? mistakes[0];
              exitImmersiveReview();
              if (target) {
                void handleGeneratePractice(target);
              } else {
                setViewMode("all");
              }
            }}
          />
        )
      ) : loading ? (
        <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-6">
          <CardListSkeleton count={4} />
        </div>
      ) : viewMode === "due" && mistakes.length === 0 && reviewStats.reviewedToday > 0 ? (
        <ReviewClearedCelebration
          locale={locale}
          stats={reviewStats}
          canStartPractice={Boolean(lastReviewedMistake) || (dueSummary?.totalCount ?? 0) > 0}
          onBackToAll={() => setViewMode("all")}
          onStartPractice={
            lastReviewedMistake
              ? () => void handleGeneratePractice(lastReviewedMistake)
              : (dueSummary?.totalCount ?? 0) > 0
                ? () => setViewMode("all")
                : undefined
          }
        />
      ) : mistakes.length === 0 ? (
        <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-6 text-sm text-[var(--ink-muted)]">
          {t.student.mistakesEmpty}
        </div>
      ) : (
        <ContentFadeIn className="grid gap-4 lg:grid-cols-2">
          {mistakes.map((mst) => {
            const textbookLabel = [
              mst.textbookTitle ? pick(mst.textbookTitle, mst.textbookTitleEn) : null,
              mst.chapterTitle ? pick(mst.chapterTitle, mst.chapterTitleEn) : null,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <MistakeFlipCard
                key={mst.id}
                mistake={mst}
                locale={locale}
                isRevealed={Boolean(revealedIds[mst.id])}
                isReviewing={reviewingId === mst.id}
                isGeneratingPractice={generatingForId === mst.id}
                masteryStyleClass={masteryStyle[mst.masteryStatus]}
                textbookLabel={textbookLabel}
                labels={mistakeCardLabels}
                onUpdateMastery={handleCardUpdateMastery}
                onSetRevealed={handleSetMistakeRevealed}
                onFsrsReview={handleCardFsrsReview}
                onGeneratePractice={handleCardGeneratePractice}
                onStartTutor={handleCardStartTutor}
                onOpenTextbookPage={
                  onOpenTextbookPage
                    ? (item) => {
                        if (!item.textbookId) return;
                        onOpenTextbookPage({
                          textbookId: item.textbookId,
                          chapterId: item.chapterId ?? null,
                          pageNumber: item.sourcePage ?? null,
                        });
                      }
                    : undefined
                }
                onEdit={handleCardEdit}
                onDelete={handleCardDelete}
              />
            );
          })}
        </ContentFadeIn>
      )}

      {/* Recent Practice History */}
      {!immersiveMode && practiceSessions.length > 0 && (
        <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
          <h3 className="mb-3 text-sm font-semibold text-[var(--ink-primary)]">
            {t.student.practiceHistoryTitle}
          </h3>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {practiceSessions.slice(0, 6).map((ps) => (
              <button
                key={ps.id}
                type="button"
                onClick={() => restorePracticeSession(ps)}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3 text-left transition hover:border-emerald-300 hover:bg-emerald-50/30"
              >
                <p className="truncate text-xs font-semibold text-[var(--ink-primary)]">{ps.title}</p>
                <div className="mt-1.5 flex items-center justify-between text-xs text-[var(--ink-muted)] tabular-nums">
                  <span>{formatLocalDate(ps.createdAt, locale)}</span>
                  <span className="font-semibold text-emerald-700">
                    {ps.status === "completed"
                      ? `${ps.score ?? 0}/${ps.maxScore}`
                      : t.common.submissionPending}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
      {/* Answer-Free Printable Worksheet (Visible ONLY in @media print) */}
      <section className="mistake-print-only">
        <div className="mb-4 border-b-2 border-slate-800 pb-2">
          <h1 className="text-lg font-bold text-[var(--ink-primary)]">
            {locale === "en"
              ? "TriEduOS Mistake Notebook — Answer-Free Practice Sheet"
              : "TriEduOS 智能错题本 · 无答案重做练习卷"}
          </h1>
          <p className="mt-1 text-xs text-[var(--ink-secondary)]">
            {locale === "en"
              ? `Total Questions: ${mistakes.length} · Printed on ${new Date().toLocaleDateString()}`
              : `共 ${mistakes.length} 题 · 打印日期：${new Date().toLocaleDateString("zh-CN")}`}
          </p>
        </div>
        {mistakes.map((mst, index) => (
          <div key={`print-${mst.id}`} className="mistake-print-card">
            <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-[var(--ink-secondary)]">
              <span>
                {index + 1}. [{localizeSubjectName(mst.subject, locale)}] {mst.knowledgePoint}
              </span>
              <span>{mst.difficulty.toUpperCase()}</span>
            </div>
            <div className="text-sm text-[var(--ink-primary)]">
              <RichContentRenderer content={mst.questionText} compact />
            </div>
            {mst.imageKey && (
              <img
                src={buildStorageDownloadUrl(mst.imageKey, "inline")}
                alt={mst.knowledgePoint}
                className="mt-2 max-h-40 object-contain"
              />
            )}
            <div className="mt-4 h-20 rounded border border-dashed border-[var(--surface-border)] p-2 text-xs text-[var(--ink-muted)]">
              {locale === "en" ? "Workspace / Redo Area:" : "重做作答区："}
            </div>
          </div>
        ))}
      </section>

      {/* Edit Mistake Modal */}
      <Dialog
        open={Boolean(editingMistake)}
        onClose={() => setEditingMistake(null)}
        ariaLabel={locale === "en" ? "Edit Mistake" : "编辑错题"}
        maxWidthClassName="max-w-xl"
        backdropClassName="print-hidden flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
        panelClassName="print-hidden max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] p-5 shadow-[var(--shadow-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2"
      >
        {editingMistake && (
          <form onSubmit={handleSaveEdit}>
            <div className="flex items-center justify-between border-b border-[var(--surface-border-subtle)] pb-3">
              <h3 className="text-base font-bold text-[var(--ink-primary)]">
                {locale === "en" ? "Edit Mistake" : "编辑错题"}
              </h3>
              <button
                type="button"
                onClick={() => setEditingMistake(null)}
                className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {(editImagePreviewUrl || editForm.imageKey) && (
                <div className="sm:col-span-2 flex flex-wrap items-center gap-3 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/50 p-2.5">
                  <img
                    src={
                      editImagePreviewUrl || buildStorageDownloadUrl(editForm.imageKey!, "inline")
                    }
                    alt="edit mistake preview"
                    className="h-14 w-20 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] object-cover"
                  />
                  <div className="min-w-0 flex-1 text-xs">
                    <p className="font-semibold text-[var(--ink-primary)]">
                      {recognizingEditPhoto
                        ? locale === "en"
                          ? "Recognizing replaced photo..."
                          : "正在识别照片内容..."
                        : locale === "en"
                          ? "Attached mistake photo"
                          : "已关联错题照片"}
                    </p>
                    {editVisionError && (
                      <InlineErrorAlert
                        message={editVisionError}
                        errorCode={editVisionErrorInfo?.code}
                        requestId={editVisionErrorInfo?.requestId}
                        dismissLabel={t.common.dismiss}
                        onDismiss={() => {
                          setEditVisionError(null);
                          setEditVisionErrorInfo(null);
                        }}
                        className="mt-1.5"
                      />
                    )}
                    {editImagePreviewUrl && (
                      <button
                        type="button"
                        disabled={recognizingEditPhoto}
                        onClick={() =>
                          void runPhotoRecognition("edit", editImagePreviewUrl, editForm.imageKey)
                        }
                        className="mt-1 inline-flex items-center gap-1 rounded-md border border-[var(--role-border)] bg-[var(--surface-card)] px-2 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)] disabled:opacity-50"
                      >
                        {recognizingEditPhoto ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3 w-3" />
                        )}
                        {locale === "en" ? "Recognize Photo" : "重新识别并填充"}
                      </button>
                    )}
                  </div>
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.student.mistakeSubjectLabel}
                </label>
                <input
                  type="text"
                  required
                  value={editForm.subject}
                  onChange={(e) => setEditForm((p) => ({ ...p, subject: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-[var(--surface-border)] px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.student.mistakeKnowledgePointLabel}
                </label>
                <input
                  type="text"
                  required
                  value={editForm.knowledgePoint}
                  onChange={(e) => setEditForm((p) => ({ ...p, knowledgePoint: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-[var(--surface-border)] px-3 py-2 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.student.mistakeQuestionLabel}
                </label>
                <textarea
                  rows={2}
                  required
                  value={editForm.questionText}
                  onChange={(e) => setEditForm((p) => ({ ...p, questionText: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-[var(--surface-border)] px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.student.mistakeStudentAnswerLabel}
                </label>
                <input
                  type="text"
                  value={editForm.studentAnswer}
                  onChange={(e) => setEditForm((p) => ({ ...p, studentAnswer: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-[var(--surface-border)] px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.student.mistakeCorrectAnswerLabel}
                </label>
                <input
                  type="text"
                  value={editForm.correctAnswer}
                  onChange={(e) => setEditForm((p) => ({ ...p, correctAnswer: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-[var(--surface-border)] px-3 py-2 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.student.mistakeErrorReasonLabel}
                </label>
                <ErrorReasonChipPicker
                  value={editForm.errorReason}
                  locale={locale}
                  diagnosing={diagnosingEdit}
                  canDiagnose={Boolean(editForm.questionText.trim())}
                  onChange={(nextVal) => setEditForm((p) => ({ ...p, errorReason: nextVal }))}
                  onDiagnose={() => void handleAIDiagnoseErrorReason("edit")}
                />
                <input
                  type="text"
                  value={editForm.errorReason}
                  onChange={(e) => setEditForm((p) => ({ ...p, errorReason: e.target.value }))}
                  className="mt-1.5 w-full rounded-lg border border-[var(--surface-border)] px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.student.mistakeDifficultyLabel}
                </label>
                <select
                  value={editForm.difficulty}
                  onChange={(e) =>
                    setEditForm((p) => ({ ...p, difficulty: e.target.value as MistakeDifficulty }))
                  }
                  className="mt-1 w-full rounded-lg border border-[var(--surface-border)] px-3 py-2 text-xs"
                >
                  <option value="easy">{t.student.diffEasy}</option>
                  <option value="medium">{t.student.diffMedium}</option>
                  <option value="hard">{t.student.diffHard}</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <TextbookChapterSelector
                  compact
                  textbookId={editForm.textbookId}
                  chapterId={editForm.chapterId}
                  onChange={({ textbookId: nextTbId, chapterId: nextChId }) => {
                    setEditForm((prev) => ({
                      ...prev,
                      textbookId: nextTbId,
                      chapterId: nextChId,
                    }));
                  }}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.student.mistakeNotesLabel}
                </label>
                <input
                  type="text"
                  value={editForm.notes}
                  onChange={(e) => setEditForm((p) => ({ ...p, notes: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-[var(--surface-border)] px-3 py-2 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <FileUploadDropzone
                  category="mistake-photos"
                  scopeId="self"
                  compact
                  disabled={savingEdit}
                  label={
                    editForm.imageKey
                      ? locale === "en"
                        ? "Drop or choose to replace mistake photo"
                        : "拖拽或选择更换错题照片"
                      : locale === "en"
                        ? "Drop or choose mistake photo"
                        : "拖拽或选择错题照片"
                  }
                  onError={(msg) => setEditVisionError(msg)}
                  onUploaded={({ object, file }) => {
                    setEditForm((prev) => ({ ...prev, imageKey: object.key }));
                    setEditVisionError(null);
                    const reader = new FileReader();
                    reader.onload = () => {
                      if (typeof reader.result === "string") {
                        setEditImagePreviewUrl(reader.result);
                      }
                    };
                    reader.readAsDataURL(file);
                  }}
                />
              </div>
              <div className="flex items-center justify-between sm:col-span-2">
                <button
                  type="button"
                  onClick={() => {
                    setPhotoModalTarget("edit");
                    setPhotoModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                >
                  <Camera className="h-3.5 w-3.5" />
                  {editForm.imageKey
                    ? locale === "en"
                      ? "Replace Photo"
                      : "更换错题照片"
                    : locale === "en"
                      ? "Attach Photo"
                      : "添加错题照片"}
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingMistake(null)}
                    className="rounded-xl border border-[var(--surface-border)] px-4 py-2 text-xs font-medium text-[var(--ink-secondary)]"
                  >
                    {locale === "en" ? "Cancel" : "取消"}
                  </button>
                  <button
                    type="submit"
                    disabled={savingEdit}
                    className="rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-[var(--role-primary-ink)] hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                  >
                    {savingEdit ? t.common.saving : t.common.save}
                  </button>
                </div>
              </div>
            </div>
          </form>
        )}
      </Dialog>

      {/* Shared Photo Capture / Crop / Shadow Removal Modal */}
      <PhotoCaptureModal
        open={photoModalOpen}
        locale={locale}
        onClose={() => setPhotoModalOpen(false)}
        onConfirm={handlePhotoConfirmed}
      />
    </div>
  );
}
