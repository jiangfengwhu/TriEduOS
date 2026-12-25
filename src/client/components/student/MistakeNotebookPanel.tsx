import {
  BookMarked,
  Camera,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Lightbulb,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type SubmitEvent } from "react";
import {
  formatIntervalLabel,
  previewMistakeSchedule,
} from "../../../shared/fsrs-engine";
import type {
  ClientAISettings,
  DueMistakesResponse,
  FsrsRating,
  Locale,
  MistakeDifficulty,
  MistakeMasteryStatus,
  MistakeNotebookItem,
  StudentAssignmentDetail,
  StudentPracticeSession,
} from "../../../shared/types";
import { useAgentContextBridge } from "../../agent/useAgentContextBridge";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import {
  buildStorageDownloadUrl,
  createStudentMistake,
  deleteStudentMistake,
  generateMistakePractice,
  importMistakeFromSubmission,
  listDueStudentMistakes,
  listStudentMistakes,
  listStudentPracticeSessions,
  recognizeMistakePhoto,
  reviewStudentMistake,
  submitPracticeAnswers,
  updateStudentMistake,
  uploadStorageFile,
} from "../../lib/api";
import type { ProcessedPhotoResult } from "../../lib/image-preprocess";
import { formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { localizeSubjectName } from "../../lib/subject";
import { getRetentionBadgeClasses } from "../../lib/ui-semantics";
import { TextbookChapterSelector } from "../textbooks/TextbookChapterSelector";
import { useConfirm } from "../ui/ConfirmDialog";
import { PhotoCaptureModal } from "../ui/PhotoCaptureModal";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { CardListSkeleton } from "../ui/Skeleton";

interface MistakeNotebookPanelProps {
  assignments: StudentAssignmentDetail[];
  aiSettings: ClientAISettings;
  onRefresh?: () => Promise<void>;
  onStartTutor: (opts: {
    subject?: string;
    mistakeId?: string;
    textbookId?: string;
    chapterId?: string;
    knowledgePoint?: string;
  }) => void;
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
  isCompleted: boolean;
  currentAnswer: string;
  showHint: boolean;
  result: PracticeAnswerResult | undefined;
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
}

const PracticeQuestionCard = memo(function PracticeQuestionCard({
  question: q,
  index: idx,
  isCompleted,
  currentAnswer,
  showHint,
  result,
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
}: PracticeQuestionCardProps) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-1.5 text-sm font-semibold text-slate-900">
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
                    : "border-transparent bg-white text-slate-700 hover:bg-emerald-50/40"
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
          className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 disabled:bg-slate-100"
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
        </div>
      )}
    </div>
  );
});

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
  onEdit,
  onDelete,
}: MistakeFlipCardProps) {
  const hasRecallContent = Boolean(
    mst.studentAnswer || mst.correctAnswer || mst.errorReason || mst.notes,
  );

  return (
    <article
      className={`flex flex-col justify-between rounded-2xl border p-5 shadow-2xs transition ${
        isRevealed
          ? "border-emerald-200 bg-white"
          : "border-slate-200 bg-white hover:border-emerald-200"
      }`}
    >
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800">
              {localizeSubjectName(mst.subject, locale)}
            </span>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
              {mst.knowledgePoint}
            </span>
            {textbookLabel && (
              <span className="rounded-md bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-700">
                {textbookLabel}
              </span>
            )}
          </div>
          <select
            value={mst.masteryStatus}
            onChange={(e) => onUpdateMastery(mst.id, e.target.value as MistakeMasteryStatus)}
            className={`rounded-full px-2.5 py-1 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 ${masteryStyleClass}`}
          >
            <option value="unmastered">{labels.masteryUnmastered}</option>
            <option value="reviewing">{labels.masteryReviewing}</option>
            <option value="mastered">{labels.masteryMastered}</option>
          </select>
        </div>

        {/* Question Prompt (Front of Flashcard) */}
        <div className="mt-3 text-sm font-semibold text-slate-900">
          <RichContentRenderer content={mst.questionText} compact />
        </div>

        {mst.imageKey && (
          <div className="mt-2.5">
            <img
              src={buildStorageDownloadUrl(mst.imageKey, "inline")}
              alt={mst.knowledgePoint}
              className="max-h-48 rounded-xl border border-slate-200 bg-slate-50 object-contain"
            />
          </div>
        )}

        {/* FSRS Retrievability & Due Metadata Pill */}
        {mst.fsrs && (() => {
          const isDueNow = !mst.fsrs.dueAt || new Date(mst.fsrs.dueAt).getTime() <= Date.now();
          return (
            <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px]">
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold ${
                  isDueNow ? "bg-indigo-100 text-indigo-800" : "bg-slate-100 text-slate-600"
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

        {/* Active-Recall Flip Area */}
        {hasRecallContent && (
          <div className="mt-3">
            {!isRevealed ? (
              <div
                data-testid="mistake-active-recall-box"
                className="flex flex-col items-center justify-between gap-2.5 rounded-xl border border-dashed border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-4 py-3.5 text-center sm:flex-row sm:text-left"
              >
                <p className="text-xs font-medium text-[var(--tone-warning-ink)]">{labels.flipPromptHint}</p>
                <button
                  type="button"
                  onClick={() => onSetRevealed(mst.id, true)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--tone-success-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--tone-success-ink)] shadow-2xs transition hover:bg-[var(--tone-success-bg)]"
                >
                  <Eye className="h-3.5 w-3.5" />
                  {labels.flipRevealBtn}
                </button>
              </div>
            ) : (
              <div className="space-y-2 rounded-xl border border-emerald-100 bg-emerald-50/30 p-3.5 text-xs text-slate-700">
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
                  <div>
                    <span className="font-semibold text-amber-700">
                      {labels.mistakeErrorReasonLabel}:{" "}
                    </span>
                    <RichContentRenderer content={mst.errorReason} compact />
                  </div>
                )}
                {mst.notes && (
                  <div>
                    <span className="font-semibold text-slate-700">
                      {labels.mistakeNotesLabel}:{" "}
                    </span>
                    <RichContentRenderer content={mst.notes} compact />
                  </div>
                )}
                {/* FSRS 4-Rating Spaced Repetition Buttons */}
                {(() => {
                  const previews = previewMistakeSchedule(
                    mst.fsrs
                      ? {
                          dueAt: mst.fsrs.dueAt,
                          fsrsState: mst.fsrs.state,
                          fsrsStability: mst.fsrs.stability,
                          fsrsDifficulty: mst.fsrs.difficulty,
                          fsrsReps: mst.fsrs.reps,
                          fsrsLapses: mst.fsrs.lapses,
                          fsrsScheduledDays: mst.fsrs.scheduledDays,
                          fsrsLearningSteps: mst.fsrs.learningSteps,
                          fsrsLastReviewAt: mst.fsrs.lastReviewAt,
                        }
                      : {},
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
                    <div className="border-t border-emerald-100 pt-2.5">
                      <p className="mb-1.5 text-[11px] font-semibold text-slate-600">
                        {locale === "en"
                          ? "FSRS Memory Rating (Schedules Next Review)"
                          : "FSRS 记忆自评（自动调度下次复习间隔）"}
                      </p>
                      <div className="grid grid-cols-4 gap-1.5">
                        {ratingItems.map((item) => (
                          <button
                            key={item.rating}
                            type="button"
                            disabled={isReviewing}
                            onClick={() => onFsrsReview(mst.id, item.rating)}
                            className={`flex flex-col items-center rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition disabled:opacity-50 ${item.cls}`}
                          >
                            <span>{item.label}</span>
                            <span className="mt-0.5 text-[10px] font-normal opacity-80">
                              {locale === "en"
                                ? previews[item.rating].intervalLabelEn
                                : previews[item.rating].intervalLabelZh}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })()}
                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => onSetRevealed(mst.id, false)}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-slate-500 hover:bg-white hover:text-slate-800"
                  >
                    <RotateCcw className="h-3 w-3" />
                    {labels.flipHideBtn}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
        <span className="text-[11px] text-slate-400 tabular-nums">
          {labels.practiceCountLabel}: {mst.practiceCount}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isGeneratingPractice}
            onClick={() => onGeneratePractice(mst)}
            className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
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
            className="rounded-lg p-1.5 text-slate-400 hover:bg-indigo-50 hover:text-indigo-600"
          >
            <Pencil className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onDelete(mst.id)}
            title={labels.deleteMistakeBtn}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>
    </article>
  );
});

export function MistakeNotebookPanel({
  assignments,
  aiSettings,
  onRefresh,
  onStartTutor,
}: MistakeNotebookPanelProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const [mistakes, setMistakes] = useState<MistakeNotebookItem[]>([]);
  const [dueSummary, setDueSummary] = useState<DueMistakesResponse | null>(null);
  const [practiceSessions, setPracticeSessions] = useState<StudentPracticeSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<"all" | "due">("all");
  const [masteryFilter, setMasteryFilter] = useState<string>("all");
  const [subjectFilter, setSubjectFilter] = useState<string>("all");
  const [difficultyFilter, setDifficultyFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  // Active-recall flip card state (hidden by default)
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});

  // Manual creation form & photo capture
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [photoModalOpen, setPhotoModalOpen] = useState(false);
  const [photoModalTarget, setPhotoModalTarget] = useState<"create" | "edit">("create");
  const [imageKey, setImageKey] = useState<string | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [recognizingPhoto, setRecognizingPhoto] = useState(false);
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

  // Edit mistake modal
  const [editingMistake, setEditingMistake] = useState<MistakeNotebookItem | null>(null);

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

  useAgentContextBridge("mistake-notebook", mistakeBridgeLayer);
  const [editForm, setEditForm] = useState({
    subject: "",
    knowledgePoint: "",
    questionText: "",
    studentAnswer: "",
    correctAnswer: "",
    errorReason: "",
    difficulty: "medium" as MistakeDifficulty,
    notes: "",
    imageKey: null as string | null,
  });
  const [savingEdit, setSavingEdit] = useState(false);

  // Active practice runner
  const [activePractice, setActivePractice] = useState<StudentPracticeSession | null>(null);
  const [practiceAnswers, setPracticeAnswers] = useState<Record<string, string>>({});
  const [revealedHints, setRevealedHints] = useState<Record<string, boolean>>({});
  const [generatingForId, setGeneratingForId] = useState<string | null>(null);
  const [submittingPractice, setSubmittingPractice] = useState(false);
  const [importingSubId, setImportingSubId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [mRes, dRes, pRes] = await Promise.all([
        listStudentMistakes({
          masteryStatus: masteryFilter !== "all" ? masteryFilter : undefined,
          subject: subjectFilter !== "all" ? subjectFilter : undefined,
          difficulty: difficultyFilter !== "all" ? difficultyFilter : undefined,
          q: searchQuery.trim() || undefined,
          dueOnly: viewMode === "due",
        }),
        listDueStudentMistakes().catch(() => null),
        listStudentPracticeSessions(),
      ]);
      setMistakes(mRes.mistakes);
      if (dRes) setDueSummary(dRes);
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
    for (const m of dueSummary?.items ?? []) {
      if (m.subject) set.add(m.subject);
    }
    return Array.from(set);
  }, [dueSummary, mistakes]);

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
        setNotice(
          locale === "en"
            ? "Enhanced mistake photo attached."
            : "已上传增强压缩后的错题照片。",
        );
        return;
      }

      setImageKey(uploaded.object.key);
      setImagePreviewUrl(result.dataUrl);
      setShowCreateForm(true);

      // Try Vision LLM auto-fill with graceful fallback
      setRecognizingPhoto(true);
      try {
        const providerCfg = getActiveProviderRequestConfig(aiSettings);
        const rec = await recognizeMistakePhoto({
          imageDataUrl: result.dataUrl,
          imageKey: uploaded.object.key,
          subject: subject || undefined,
          locale,
          ...providerCfg,
        });
        if (rec.recognized && rec.draft) {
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
          setNotice(
            locale === "en"
              ? "Photo uploaded & enhanced. Vision auto-fill unavailable — please enter question details below."
              : "错题照片已完成去阴影增强并上传（未配置多模态识别时请手动补充题干）。",
          );
        }
      } finally {
        setRecognizingPhoto(false);
      }
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    }
  }

  async function handleFsrsReview(mistakeId: string, rating: FsrsRating) {
    setReviewingId(mistakeId);
    setError(null);
    setNotice(null);
    try {
      const res = await reviewStudentMistake(mistakeId, { rating });
      const dueMs = res.mistake.fsrs?.dueAt
        ? Math.max(60000, new Date(res.mistake.fsrs.dueAt).getTime() - Date.now())
        : 60000;
      const intervalStr = formatIntervalLabel(Math.round(dueMs / 60000), locale);
      setNotice(
        locale === "en"
          ? `FSRS scheduled next review in ${intervalStr}.`
          : `FSRS 记忆调度已更新：下次复习间隔 ${intervalStr}。`,
      );
      setRevealedIds((prev) => ({ ...prev, [mistakeId]: false }));
      await loadData();
      void onRefresh?.();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setReviewingId(null);
    }
  }

  function openEditModal(mst: MistakeNotebookItem) {
    setEditingMistake(mst);
    setEditForm({
      subject: mst.subject,
      knowledgePoint: mst.knowledgePoint,
      questionText: mst.questionText,
      studentAnswer: mst.studentAnswer,
      correctAnswer: mst.correctAnswer,
      errorReason: mst.errorReason,
      difficulty: mst.difficulty,
      notes: mst.notes,
      imageKey: mst.imageKey ?? null,
    });
  }

  async function handleSaveEdit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editingMistake) return;
    setSavingEdit(true);
    setError(null);
    try {
      await updateStudentMistake(editingMistake.id, {
        subject: editForm.subject.trim(),
        knowledgePoint: editForm.knowledgePoint.trim(),
        questionText: editForm.questionText.trim(),
        studentAnswer: editForm.studentAnswer.trim(),
        correctAnswer: editForm.correctAnswer.trim(),
        errorReason: editForm.errorReason.trim(),
        difficulty: editForm.difficulty,
        notes: editForm.notes.trim(),
        imageKey: editForm.imageKey,
      });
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
      if (res.alreadyImported) {
        setNotice(t.student.importDuplicateNotice);
      } else if (res.createdCount > 1) {
        setNotice(t.student.importSplitNotice.replace("{count}", String(res.createdCount)));
      } else {
        setNotice(t.student.mistakeImportedSuccess);
      }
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
      });
      setActivePractice(res.session);
      setPracticeAnswers({});
      setRevealedHints({});
      await loadData();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.ai.errorMessage));
    } finally {
      setGeneratingForId(null);
    }
  }

  async function handleSubmitPractice() {
    if (!activePractice || submittingPractice) return;
    setSubmittingPractice(true);
    setError(null);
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
      await loadData();
      void onRefresh?.();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setSubmittingPractice(false);
    }
  }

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

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BookMarked className="h-5 w-5 text-emerald-600" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">{t.student.mistakesTitle}</h2>
              <p className="text-xs text-slate-500">{t.student.mistakesSubtitle}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 print-hidden">
            {mistakes.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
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
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
            >
              <Camera className="h-3.5 w-3.5" />
              {locale === "en" ? "Photo Capture" : "拍照录题"}
            </button>
            <button
              type="button"
              onClick={() => setShowCreateForm((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <Plus className="h-4 w-4" />
              {t.student.addMistakeBtn}
            </button>
          </div>
        </div>

        {/* FSRS Due Review Queue Tab + Multi-Dimensional Filters */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3.5 print-hidden">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={viewMode === "all"}
              onClick={() => setViewMode("all")}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                viewMode === "all"
                  ? "bg-[var(--role-primary)] text-white shadow-2xs"
                  : "border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {locale === "en" ? "All Mistakes" : "全部错题"}
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "due"}
              onClick={() => setViewMode("due")}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                viewMode === "due"
                  ? "bg-indigo-600 text-white shadow-2xs"
                  : "border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)] hover:opacity-90"
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              {locale === "en" ? "Today's FSRS Due" : "今日到期复习 (FSRS)"}
              <span className="rounded-full bg-white/25 px-1.5 py-0.5 text-[10px] font-bold">
                {dueSummary?.dueCount ?? 0}
              </span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={locale === "en" ? "Search keyword..." : "搜索知识点/题干..."}
                className="w-40 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs focus:border-emerald-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              />
            </div>
            <select
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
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
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">{locale === "en" ? "All Difficulty" : "全部难度"}</option>
              <option value="easy">{t.student.diffEasy}</option>
              <option value="medium">{t.student.diffMedium}</option>
              <option value="hard">{t.student.diffHard}</option>
            </select>
          </div>
        </div>

        {/* Mastery Filters */}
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
                  ? "bg-emerald-600 text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* One-Click Import from Graded Submissions */}
        {gradedAssignments.length > 0 && (
          <div className="mt-4 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
            <p className="text-xs font-semibold text-slate-700">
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
                        : "border-amber-200 bg-white text-amber-800 hover:bg-amber-50"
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
        {error && <p className="mt-3 text-xs font-medium text-rose-600">{error}</p>}

        {/* Manual Mistake Entry Form */}
        {showCreateForm && (
          <form
            onSubmit={handleCreateMistake}
            className="mt-4 grid gap-3 rounded-xl border border-emerald-200 bg-emerald-50/30 p-4 sm:grid-cols-2"
          >
            <div className="sm:col-span-2">
              {(imagePreviewUrl || imageKey) && (
                <div className="mb-2 flex items-center gap-3 rounded-xl border border-indigo-200 bg-white p-2.5">
                  <img
                    src={imagePreviewUrl || buildStorageDownloadUrl(imageKey!, "inline")}
                    alt="mistake preview"
                    className="h-16 w-24 rounded-lg object-cover border border-slate-200"
                  />
                  <div className="flex-1 text-xs">
                    <p className="font-semibold text-slate-800">
                      {recognizingPhoto
                        ? locale === "en"
                          ? "Recognizing question via Vision AI..."
                          : "正在调用多模态识别题目..."
                        : locale === "en"
                          ? "Enhanced mistake photo attached"
                          : "已附加去阴影增强错题照片"}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setImageKey(null);
                        setImagePreviewUrl(null);
                      }}
                      className="mt-1 text-[11px] font-medium text-rose-600 hover:underline"
                    >
                      {locale === "en" ? "Remove photo" : "移除照片"}
                    </button>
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
              <label className="block text-xs font-semibold text-slate-700">
                {t.student.mistakeSubjectLabel}
              </label>
              <input
                type="text"
                required
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={t.student.mistakeSubjectPlaceholder}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                {t.student.mistakeKnowledgePointLabel}
              </label>
              <input
                type="text"
                required
                value={knowledgePoint}
                onChange={(e) => setKnowledgePoint(e.target.value)}
                placeholder={t.student.mistakeKnowledgePointPlaceholder}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700">
                {t.student.mistakeQuestionLabel}
              </label>
              <textarea
                rows={2}
                required
                value={questionText}
                onChange={(e) => setQuestionText(e.target.value)}
                placeholder={t.student.mistakeQuestionPlaceholder}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                {t.student.mistakeStudentAnswerLabel}
              </label>
              <input
                type="text"
                value={studentAnswer}
                onChange={(e) => setStudentAnswer(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                {t.student.mistakeCorrectAnswerLabel}
              </label>
              <input
                type="text"
                value={correctAnswer}
                onChange={(e) => setCorrectAnswer(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                {t.student.mistakeErrorReasonLabel}
              </label>
              <input
                type="text"
                value={errorReason}
                onChange={(e) => setErrorReason(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                {t.student.mistakeDifficultyLabel}
              </label>
              <select
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value as MistakeDifficulty)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              >
                <option value="easy">{t.student.diffEasy}</option>
                <option value="medium">{t.student.diffMedium}</option>
                <option value="hard">{t.student.diffHard}</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700">
                {t.student.mistakeNotesLabel}
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
            </div>
            <div className="flex justify-end gap-2 sm:col-span-2">
              <button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {saving ? t.common.saving : t.common.save}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Active AI "举一反三" Practice Session Runner */}
      {activePractice && (
        <section className="rounded-2xl border-2 border-emerald-200 bg-white p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <span className="inline-flex items-center gap-1 rounded-full bg-teal-100 px-2.5 py-0.5 text-[11px] font-semibold text-teal-800">
                <Sparkles className="h-3 w-3" />
                {t.student.practicePanelTitle}
              </span>
              <h3 className="mt-1 text-base font-bold text-slate-900">{activePractice.title}</h3>
            </div>
            {activePractice.status === "completed" && typeof activePractice.score === "number" && (
              <span className="rounded-xl bg-emerald-100 px-3 py-1.5 text-sm font-bold text-emerald-800 tabular-nums">
                {t.student.practiceScoreLabel}: {activePractice.score}/{activePractice.maxScore}
              </span>
            )}
          </div>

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
                  isCompleted={activePractice.status === "completed"}
                  currentAnswer={currentAnswer}
                  showHint={showHint}
                  result={result}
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

      {/* Mistake Active-Recall Flip Cards */}
      {loading ? (
        <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-6">
          <CardListSkeleton count={4} />
        </div>
      ) : mistakes.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
          {t.student.mistakesEmpty}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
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
                onEdit={handleCardEdit}
                onDelete={handleCardDelete}
              />
            );
          })}
        </div>
      )}

      {/* Recent Practice History */}
      {practiceSessions.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <h3 className="mb-3 text-sm font-semibold text-slate-800">
            {t.student.practiceHistoryTitle}
          </h3>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {practiceSessions.slice(0, 6).map((ps) => (
              <button
                key={ps.id}
                type="button"
                onClick={() => restorePracticeSession(ps)}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-left transition hover:border-emerald-300 hover:bg-emerald-50/30"
              >
                <p className="truncate text-xs font-semibold text-slate-900">{ps.title}</p>
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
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
          <h1 className="text-lg font-bold text-slate-900">
            {locale === "en"
              ? "TriEduOS Mistake Notebook — Answer-Free Practice Sheet"
              : "TriEduOS 智能错题本 · 无答案重做练习卷"}
          </h1>
          <p className="mt-1 text-xs text-slate-600">
            {locale === "en"
              ? `Total Questions: ${mistakes.length} · Printed on ${new Date().toLocaleDateString()}`
              : `共 ${mistakes.length} 题 · 打印日期：${new Date().toLocaleDateString("zh-CN")}`}
          </p>
        </div>
        {mistakes.map((mst, index) => (
          <div key={`print-${mst.id}`} className="mistake-print-card">
            <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-slate-700">
              <span>
                {index + 1}. [{localizeSubjectName(mst.subject, locale)}] {mst.knowledgePoint}
              </span>
              <span>{mst.difficulty.toUpperCase()}</span>
            </div>
            <div className="text-sm text-slate-900">
              <RichContentRenderer content={mst.questionText} compact />
            </div>
            {mst.imageKey && (
              <img
                src={buildStorageDownloadUrl(mst.imageKey, "inline")}
                alt={mst.knowledgePoint}
                className="mt-2 max-h-40 object-contain"
              />
            )}
            <div className="mt-4 h-20 rounded border border-dashed border-slate-300 p-2 text-[10px] text-slate-400">
              {locale === "en" ? "Workspace / Redo Area:" : "重做作答区："}
            </div>
          </div>
        ))}
      </section>

      {/* Edit Mistake Modal */}
      {editingMistake && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs print-hidden"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveEdit}
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                {locale === "en" ? "Edit Mistake" : "编辑错题"}
              </h3>
              <button
                type="button"
                onClick={() => setEditingMistake(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  {t.student.mistakeSubjectLabel}
                </label>
                <input
                  type="text"
                  required
                  value={editForm.subject}
                  onChange={(e) => setEditForm((p) => ({ ...p, subject: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  {t.student.mistakeKnowledgePointLabel}
                </label>
                <input
                  type="text"
                  required
                  value={editForm.knowledgePoint}
                  onChange={(e) => setEditForm((p) => ({ ...p, knowledgePoint: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700">
                  {t.student.mistakeQuestionLabel}
                </label>
                <textarea
                  rows={2}
                  required
                  value={editForm.questionText}
                  onChange={(e) => setEditForm((p) => ({ ...p, questionText: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  {t.student.mistakeStudentAnswerLabel}
                </label>
                <input
                  type="text"
                  value={editForm.studentAnswer}
                  onChange={(e) => setEditForm((p) => ({ ...p, studentAnswer: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  {t.student.mistakeCorrectAnswerLabel}
                </label>
                <input
                  type="text"
                  value={editForm.correctAnswer}
                  onChange={(e) => setEditForm((p) => ({ ...p, correctAnswer: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  {t.student.mistakeErrorReasonLabel}
                </label>
                <input
                  type="text"
                  value={editForm.errorReason}
                  onChange={(e) => setEditForm((p) => ({ ...p, errorReason: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  {t.student.mistakeDifficultyLabel}
                </label>
                <select
                  value={editForm.difficulty}
                  onChange={(e) =>
                    setEditForm((p) => ({ ...p, difficulty: e.target.value as MistakeDifficulty }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                >
                  <option value="easy">{t.student.diffEasy}</option>
                  <option value="medium">{t.student.diffMedium}</option>
                  <option value="hard">{t.student.diffHard}</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700">
                  {t.student.mistakeNotesLabel}
                </label>
                <input
                  type="text"
                  value={editForm.notes}
                  onChange={(e) => setEditForm((p) => ({ ...p, notes: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <div className="flex items-center justify-between sm:col-span-2">
                <button
                  type="button"
                  onClick={() => {
                    setPhotoModalTarget("edit");
                    setPhotoModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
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
                    className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600"
                  >
                    {locale === "en" ? "Cancel" : "取消"}
                  </button>
                  <button
                    type="submit"
                    disabled={savingEdit}
                    className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {savingEdit ? t.common.saving : t.common.save}
                  </button>
                </div>
              </div>
            </div>
          </form>
        </div>
      )}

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
