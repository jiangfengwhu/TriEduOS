import {
  BookMarked,
  CheckCircle2,
  Eye,
  EyeOff,
  Lightbulb,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type {
  ClientAISettings,
  MistakeDifficulty,
  MistakeMasteryStatus,
  MistakeNotebookItem,
  StudentAssignmentDetail,
  StudentPracticeSession,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import {
  createStudentMistake,
  deleteStudentMistake,
  generateMistakePractice,
  importMistakeFromSubmission,
  listStudentMistakes,
  listStudentPracticeSessions,
  submitPracticeAnswers,
  updateStudentMistake,
} from "../../lib/api";
import { formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { localizeSubjectName } from "../../lib/subject";
import { TextbookChapterSelector } from "../textbooks/TextbookChapterSelector";
import { useConfirm } from "../ui/ConfirmDialog";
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

export function MistakeNotebookPanel({
  assignments,
  aiSettings,
  onRefresh,
  onStartTutor,
}: MistakeNotebookPanelProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const [mistakes, setMistakes] = useState<MistakeNotebookItem[]>([]);
  const [practiceSessions, setPracticeSessions] = useState<StudentPracticeSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [masteryFilter, setMasteryFilter] = useState<string>("all");

  // Active-recall flip card state (hidden by default)
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});

  // Manual creation form
  const [showCreateForm, setShowCreateForm] = useState(false);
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
      const [mRes, pRes] = await Promise.all([
        listStudentMistakes(
          masteryFilter !== "all" ? { masteryStatus: masteryFilter } : undefined,
        ),
        listStudentPracticeSessions(),
      ]);
      setMistakes(mRes.mistakes);
      setPracticeSessions(pRes.sessions);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoading(false);
    }
  }, [masteryFilter, t]);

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

  async function handleCreateMistake(e: FormEvent) {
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
          <div className="flex flex-wrap items-center gap-2">
            {mistakes.length > 0 && (
              <button
                type="button"
                onClick={toggleRevealAll}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100"
              >
                {allRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                {allRevealed ? t.student.collapseAllAnswersBtn : t.student.expandAllAnswersBtn}
              </button>
            )}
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

        {/* Mastery Filters */}
        <div className="mt-4 flex flex-wrap gap-1.5">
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
                <div
                  key={q.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/60 p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-1.5 text-sm font-semibold text-slate-900">
                      <span className="shrink-0">{idx + 1}.</span>
                      <RichContentRenderer content={q.prompt} compact />
                    </div>
                    <span className="shrink-0 text-xs font-semibold text-teal-700 tabular-nums">
                      {q.points} {t.teacher.asgPointsUnit}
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
                              disabled={activePractice.status === "completed"}
                              checked={checked}
                              onChange={() =>
                                setPracticeAnswers((prev) => ({
                                  ...prev,
                                  [q.id]: opt,
                                }))
                              }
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
                      disabled={activePractice.status === "completed"}
                      value={currentAnswer}
                      onChange={(e) =>
                        setPracticeAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                      }
                      placeholder={t.student.quizAnswerPlaceholder}
                      className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 disabled:bg-slate-100"
                    />
                  )}

                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setRevealedHints((prev) => ({ ...prev, [q.id]: !prev[q.id] }))
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:text-amber-800"
                    >
                      <Lightbulb className="h-3.5 w-3.5" />
                      {showHint ? t.student.practiceHideHintBtn : t.student.practiceHintBtn}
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
                        <span>
                          {result.isCorrect
                            ? t.student.practiceCorrectBadge
                            : t.student.practiceReviewBadge}
                        </span>
                        <span>
                          +{result.earnedPoints}/{result.maxPoints}
                        </span>
                      </div>
                      <div className="mt-1.5">
                        <span className="font-semibold">{t.student.practiceReferenceLabel}: </span>
                        <RichContentRenderer content={q.referenceAnswer} compact />
                      </div>
                      <div className="mt-1.5">
                        <span className="font-semibold">
                          {t.student.practiceExplanationLabel}:{" "}
                        </span>
                        <RichContentRenderer content={q.explanation} compact />
                      </div>
                    </div>
                  )}
                </div>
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
            const isRevealed = Boolean(revealedIds[mst.id]);
            const hasRecallContent = Boolean(
              mst.studentAnswer || mst.correctAnswer || mst.errorReason || mst.notes,
            );
            return (
              <article
                key={mst.id}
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
                      {(mst.textbookTitle || mst.chapterTitle) && (
                        <span className="rounded-md bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-700">
                          {[
                            mst.textbookTitle
                              ? pick(mst.textbookTitle, mst.textbookTitleEn)
                              : null,
                            mst.chapterTitle
                              ? pick(mst.chapterTitle, mst.chapterTitleEn)
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      )}
                    </div>
                    <select
                      value={mst.masteryStatus}
                      onChange={(e) =>
                        void handleUpdateMastery(mst.id, e.target.value as MistakeMasteryStatus)
                      }
                      className={`rounded-full px-2.5 py-1 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 ${masteryStyle[mst.masteryStatus]}`}
                    >
                      <option value="unmastered">{t.student.masteryUnmastered}</option>
                      <option value="reviewing">{t.student.masteryReviewing}</option>
                      <option value="mastered">{t.student.masteryMastered}</option>
                    </select>
                  </div>

                  {/* Question Prompt (Front of Flashcard) */}
                  <div className="mt-3 text-sm font-semibold text-slate-900">
                    <RichContentRenderer content={mst.questionText} compact />
                  </div>

                  {/* Active-Recall Flip Area */}
                  {hasRecallContent && (
                    <div className="mt-3">
                      {!isRevealed ? (
                        <div className="flex flex-col items-center justify-between gap-2.5 rounded-xl border border-dashed border-amber-200 bg-amber-50/40 px-4 py-3.5 text-center sm:flex-row sm:text-left">
                          <p className="text-xs font-medium text-amber-900/90">
                            {t.student.flipPromptHint}
                          </p>
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedIds((prev) => ({ ...prev, [mst.id]: true }))
                            }
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-700 shadow-2xs transition hover:bg-emerald-50"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            {t.student.flipRevealBtn}
                          </button>
                        </div>
                      ) : (
                        <div className="space-y-2 rounded-xl border border-emerald-100 bg-emerald-50/30 p-3.5 text-xs text-slate-700">
                          {mst.studentAnswer && (
                            <div>
                              <span className="font-semibold text-rose-700">
                                {t.student.mistakeStudentAnswerLabel}:{" "}
                              </span>
                              <RichContentRenderer content={mst.studentAnswer} compact />
                            </div>
                          )}
                          {mst.correctAnswer && (
                            <div>
                              <span className="font-semibold text-emerald-700">
                                {t.student.mistakeCorrectAnswerLabel}:{" "}
                              </span>
                              <RichContentRenderer content={mst.correctAnswer} compact />
                            </div>
                          )}
                          {mst.errorReason && (
                            <div>
                              <span className="font-semibold text-amber-700">
                                {t.student.mistakeErrorReasonLabel}:{" "}
                              </span>
                              <RichContentRenderer content={mst.errorReason} compact />
                            </div>
                          )}
                          {mst.notes && (
                            <div>
                              <span className="font-semibold text-slate-700">
                                {t.student.mistakeNotesLabel}:{" "}
                              </span>
                              <RichContentRenderer content={mst.notes} compact />
                            </div>
                          )}
                          <div className="flex justify-end pt-1">
                            <button
                              type="button"
                              onClick={() =>
                                setRevealedIds((prev) => ({ ...prev, [mst.id]: false }))
                              }
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-slate-500 hover:bg-white hover:text-slate-800"
                            >
                              <RotateCcw className="h-3 w-3" />
                              {t.student.flipHideBtn}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                  <span className="text-[11px] text-slate-400 tabular-nums">
                    {t.student.practiceCountLabel}: {mst.practiceCount}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={generatingForId === mst.id}
                      onClick={() => void handleGeneratePractice(mst)}
                      className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {generatingForId === mst.id
                        ? t.student.generatingPractice
                        : t.student.generatePracticeBtn}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onStartTutor({
                          subject: mst.subject,
                          mistakeId: mst.id,
                          textbookId: mst.textbookId ?? undefined,
                          chapterId: mst.chapterId ?? undefined,
                          knowledgePoint: mst.knowledgePoint,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                    >
                      {t.student.askTutorBtn}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteMistake(mst.id)}
                      title={t.student.deleteMistakeBtn}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </article>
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
    </div>
  );
}
