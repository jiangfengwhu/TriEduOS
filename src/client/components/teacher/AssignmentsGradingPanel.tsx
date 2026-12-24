import {
  CheckCircle2,
  ClipboardCheck,
  FileText,
  Pencil,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type {
  AIGradeSuggestion,
  AssignmentItem,
  AssignmentQuestion,
  AssignmentRubricItem,
  ClientAISettings,
  SchoolClassSummary,
  StorageObjectSummary,
  SubmissionItem,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import {
  createClassAssignment,
  deleteAssignment,
  generateAssignmentAI,
  gradeSubmission,
  listAssignmentSubmissions,
  listClassAssignments,
  requestAIGradeSuggestion,
  updateAssignment,
} from "../../lib/api";
import { formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { isAbortError } from "../../lib/useAsyncResource";
import { TextbookChapterSelector } from "../textbooks/TextbookChapterSelector";
import { useConfirm } from "../ui/ConfirmDialog";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";

interface AssignmentsGradingPanelProps {
  classes: SchoolClassSummary[];
  materials: StorageObjectSummary[];
  aiSettings: ClientAISettings;
  onRefreshDashboard: () => Promise<void>;
}

export function AssignmentsGradingPanel({
  classes,
  materials,
  aiSettings,
  onRefreshDashboard,
}: AssignmentsGradingPanelProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const [selectedClassId, setSelectedClassId] = useState<string>(classes[0]?.id ?? "");
  const [assignments, setAssignments] = useState<AssignmentItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyAssignmentId, setBusyAssignmentId] = useState<string | null>(null);

  // Create / Edit Assignment Form
  const [editingId, setEditingId] = useState<string | null>(null);
  const [assignmentType, setAssignmentType] = useState<"homework" | "quiz">("homework");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [dueDate, setDueDate] = useState("2026-12-30");
  const [maxScore, setMaxScore] = useState(100);
  const [attachmentKey, setAttachmentKey] = useState<string>("");
  const [questions, setQuestions] = useState<AssignmentQuestion[]>([]);
  const [rubric, setRubric] = useState<AssignmentRubricItem[]>([]);
  const [textbookId, setTextbookId] = useState<string | null>(null);
  const [chapterId, setChapterId] = useState<string | null>(null);
  const [knowledgePointsText, setKnowledgePointsText] = useState("");
  const [aiTopic, setAiTopic] = useState("");
  const [generatingAI, setGeneratingAI] = useState(false);
  const [savingAsg, setSavingAsg] = useState(false);
  const [asgNotice, setAsgNotice] = useState<string | null>(null);
  const [asgError, setAsgError] = useState<string | null>(null);

  // Submissions & AI Grading State
  const [activeAssignment, setActiveAssignment] = useState<AssignmentItem | null>(null);
  const [submissions, setSubmissions] = useState<SubmissionItem[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [aiGradingSubId, setAiGradingSubId] = useState<string | null>(null);
  const [savingGradeSubId, setSavingGradeSubId] = useState<string | null>(null);
  const [draftScores, setDraftScores] = useState<Record<string, string>>({});
  const [draftFeedbacks, setDraftFeedbacks] = useState<Record<string, string>>({});
  const [aiSuggestions, setAiSuggestions] = useState<Record<string, AIGradeSuggestion>>({});
  const [gradeNotice, setGradeNotice] = useState<string | null>(null);

  const selectedClass = classes.find((c) => c.id === selectedClassId);

  const loadAssignments = useCallback(
    async (clsId: string, signal?: AbortSignal) => {
      if (!clsId) {
        setAssignments([]);
        setLoadError(null);
        return;
      }
      setLoading(true);
      setLoadError(null);
      try {
        const res = await listClassAssignments(clsId, signal);
        if (signal?.aborted) return;
        setAssignments(res.assignments);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setLoadError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    if (!selectedClassId && classes[0]?.id) {
      setSelectedClassId(classes[0].id);
    }
  }, [classes, selectedClassId]);

  useEffect(() => {
    if (!selectedClassId) return;
    const controller = new AbortController();
    void loadAssignments(selectedClassId, controller.signal);
    setActiveAssignment(null);
    setSubmissions([]);
    setActionError(null);
    return () => controller.abort();
  }, [selectedClassId, loadAssignments]);

  function resetForm() {
    setEditingId(null);
    setAssignmentType("homework");
    setTitle("");
    setDescription("");
    setDueDate("2026-12-30");
    setMaxScore(100);
    setAttachmentKey("");
    setQuestions([]);
    setRubric([]);
    setTextbookId(null);
    setChapterId(null);
    setKnowledgePointsText("");
    setAiTopic("");
    setAsgError(null);
  }

  function startEditAssignment(asg: AssignmentItem) {
    setEditingId(asg.id);
    setAssignmentType(asg.assignmentType ?? "homework");
    setTitle(pick(asg.titleZh, asg.titleEn));
    setDescription(pick(asg.descriptionZh, asg.descriptionEn));
    setDueDate(asg.dueAt.slice(0, 10));
    setMaxScore(asg.maxScore);
    setAttachmentKey(asg.attachmentKey ?? "");
    setQuestions(asg.questions ?? []);
    setRubric(asg.rubric ?? []);
    setTextbookId(asg.textbookId ?? null);
    setChapterId(asg.chapterId ?? null);
    setKnowledgePointsText((asg.knowledgePoints ?? []).join(", "));
    setAsgNotice(null);
    setAsgError(null);
  }

  async function handleGenerateQuestionsAI() {
    const topicText = aiTopic.trim() || title.trim();
    if (!topicText) return;
    setGeneratingAI(true);
    setAsgError(null);
    try {
      const providerCfg = getActiveProviderRequestConfig(aiSettings);
      const parsedKnowledgePoints = knowledgePointsText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await generateAssignmentAI({
        ...providerCfg,
        locale,
        subject: selectedClass?.subject || t.common.defaultSubjectMath,
        topic: topicText,
        gradeLevel: selectedClass?.gradeLevel ?? 8,
        stage: selectedClass?.stage,
        textbookId: textbookId || undefined,
        chapterId: chapterId || undefined,
        knowledgePoints: parsedKnowledgePoints.length > 0 ? parsedKnowledgePoints : undefined,
        assignmentType,
        questionCount: 3,
        maxScore,
      });
      setTitle(locale === "en" ? res.titleEn : res.titleZh);
      setDescription(locale === "en" ? res.descriptionEn : res.descriptionZh);
      setQuestions(res.questions);
      setRubric(res.rubric);
    } catch (err) {
      setAsgError(getLocalizedErrorMessage(err, t, t.ai.errorMessage));
    } finally {
      setGeneratingAI(false);
    }
  }

  async function handleSaveAssignment(
    e: FormEvent | null,
    targetStatus: "draft" | "published" | "closed",
  ) {
    if (e) e.preventDefault();
    if (!selectedClassId || !title.trim()) return;
    setSavingAsg(true);
    setAsgError(null);
    setAsgNotice(null);
    try {
      const trimmedTitle = title.trim();
      const trimmedDesc = description.trim();
      const parsedKnowledgePoints = knowledgePointsText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const payload = {
        titleZh: locale === "zh-CN" ? trimmedTitle : "",
        titleEn: locale === "en" ? trimmedTitle : "",
        descriptionZh: locale === "zh-CN" ? trimmedDesc : "",
        descriptionEn: locale === "en" ? trimmedDesc : "",
        assignmentType,
        dueAt: `${dueDate}T12:00:00Z`,
        maxScore,
        status: targetStatus,
        attachmentKey: attachmentKey || null,
        textbookId: textbookId || null,
        chapterId: chapterId || null,
        knowledgePoints: parsedKnowledgePoints,
        questions,
        rubric,
      };
      if (editingId) {
        await updateAssignment(editingId, payload);
      } else {
        await createClassAssignment(selectedClassId, payload);
      }
      setAsgNotice(t.teacher.asgSavedSuccess);
      resetForm();
      await loadAssignments(selectedClassId);
      await onRefreshDashboard();
    } catch (err) {
      setAsgError(getLocalizedErrorMessage(err, t));
    } finally {
      setSavingAsg(false);
    }
  }

  async function handleStatusQuickChange(
    asg: AssignmentItem,
    nextStatus: "draft" | "published" | "closed",
  ) {
    setBusyAssignmentId(asg.id);
    setActionError(null);
    try {
      await updateAssignment(asg.id, { status: nextStatus });
      await loadAssignments(selectedClassId);
      await onRefreshDashboard();
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setBusyAssignmentId(null);
    }
  }

  async function handleDeleteAssignment(id: string) {
    const ok = await confirm({
      title: t.confirm.deleteAssignmentTitle,
      description: t.confirm.deleteAssignmentDesc,
      variant: "danger",
    });
    if (!ok) return;
    setBusyAssignmentId(id);
    setActionError(null);
    try {
      await deleteAssignment(id);
      if (activeAssignment?.id === id) {
        setActiveAssignment(null);
        setSubmissions([]);
      }
      await loadAssignments(selectedClassId);
      await onRefreshDashboard();
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setBusyAssignmentId(null);
    }
  }

  async function handleInspectSubmissions(asg: AssignmentItem) {
    setActiveAssignment(asg);
    setLoadingSubs(true);
    setGradeNotice(null);
    setActionError(null);
    try {
      const res = await listAssignmentSubmissions(asg.id);
      setActiveAssignment(res.assignment);
      setSubmissions(res.submissions);
      const nextScores: Record<string, string> = {};
      const nextFeedbacks: Record<string, string> = {};
      const nextAi: Record<string, AIGradeSuggestion> = {};
      for (const sub of res.submissions) {
        nextScores[sub.id] = sub.score !== null ? String(sub.score) : "";
        nextFeedbacks[sub.id] = sub.feedback ?? "";
        if (sub.aiFeedback) {
          nextAi[sub.id] = sub.aiFeedback;
        }
      }
      setDraftScores(nextScores);
      setDraftFeedbacks(nextFeedbacks);
      setAiSuggestions(nextAi);
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoadingSubs(false);
    }
  }

  async function handleOneClickAIGrade(sub: SubmissionItem) {
    setAiGradingSubId(sub.id);
    setGradeNotice(null);
    setActionError(null);
    try {
      const providerCfg = getActiveProviderRequestConfig(aiSettings);
      const { suggestion } = await requestAIGradeSuggestion(sub.id, {
        ...providerCfg,
        locale,
      });
      setAiSuggestions((prev) => ({ ...prev, [sub.id]: suggestion }));
      setDraftScores((prev) => ({ ...prev, [sub.id]: String(suggestion.suggestedScore) }));
      setDraftFeedbacks((prev) => ({ ...prev, [sub.id]: suggestion.feedback }));
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t, t.ai.errorMessage));
    } finally {
      setAiGradingSubId(null);
    }
  }

  async function handleConfirmGrade(sub: SubmissionItem) {
    const scoreNum = Number(draftScores[sub.id]);
    if (!Number.isFinite(scoreNum)) return;
    setSavingGradeSubId(sub.id);
    setGradeNotice(null);
    setActionError(null);
    try {
      await gradeSubmission(sub.id, {
        score: scoreNum,
        feedback: draftFeedbacks[sub.id] ?? "",
      });
      setGradeNotice(t.teacher.subGradedSuccess);
      if (activeAssignment) {
        await handleInspectSubmissions(activeAssignment);
      }
      await onRefreshDashboard();
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setSavingGradeSubId(null);
    }
  }

  const statusBadge = (status: AssignmentItem["status"]) => {
    if (status === "published") {
      return (
        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
          {t.common.assignmentPublished}
        </span>
      );
    }
    if (status === "closed") {
      return (
        <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700">
          {t.common.assignmentClosed}
        </span>
      );
    }
    return (
      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
        {t.common.assignmentDraft}
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* Class Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-3.5 shadow-2xs">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="h-5 w-5 text-indigo-600" />
          <span className="text-sm font-semibold text-slate-900">{t.teacher.selectClassLabel}</span>
        </div>
        <select
          value={selectedClassId}
          onChange={(e) => setSelectedClassId(e.target.value)}
          className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm font-medium text-slate-800"
        >
          {classes.map((cls) => (
            <option key={cls.id} value={cls.id}>
              {pick(cls.className, cls.classNameEn)}
            </option>
          ))}
        </select>
      </div>

      <div className="grid gap-6 xl:grid-cols-12">
        {/* Left: Create / Edit Assignment & AI Question Generator */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs xl:col-span-5">
          <h3 className="mb-3 text-base font-semibold text-slate-900">
            {editingId ? t.teacher.asgEditTitle : t.teacher.asgCreateTitle}
          </h3>

          {/* AI Question & Rubric Generator Bar */}
          <div className="mb-4 rounded-xl border border-indigo-100 bg-indigo-50/50 p-3">
            <label className="mb-1 block text-xs font-semibold text-indigo-900">
              {t.teacher.asgAiTopicLabel}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={aiTopic}
                onChange={(e) => setAiTopic(e.target.value)}
                placeholder={t.teacher.lpTopicPlaceholder}
                className="min-w-0 flex-1 rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={generatingAI || (!aiTopic.trim() && !title.trim())}
                onClick={() => void handleGenerateQuestionsAI()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>{generatingAI ? t.teacher.asgAiGeneratingBtn : t.teacher.asgAiGenerateBtn}</span>
              </button>
            </div>
          </div>

          <form onSubmit={(e) => void handleSaveAssignment(e, "published")} className="space-y-3">
            <TextbookChapterSelector
              compact
              classId={selectedClassId || null}
              textbookId={textbookId}
              chapterId={chapterId}
              onChange={({ textbookId: nextTbId, chapterId: nextChId, chapter }) => {
                setTextbookId(nextTbId);
                setChapterId(nextChId);
                if (chapter) {
                  const chTitle = locale === "en" ? chapter.titleEn : chapter.titleZh;
                  if (!aiTopic.trim()) {
                    setAiTopic(chapter.code ? `${chapter.code} ${chTitle}` : chTitle);
                  }
                  if (chapter.keyPoints.length > 0) {
                    setKnowledgePointsText(chapter.keyPoints.join(", "));
                  }
                }
              }}
            />
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">
                {t.textbooks.knowledgePointsLabel}
              </label>
              <input
                type="text"
                value={knowledgePointsText}
                onChange={(e) => setKnowledgePointsText(e.target.value)}
                placeholder={t.textbooks.knowledgePointsPlaceholder}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.asgTypeLabel}
                </label>
                <select
                  value={assignmentType}
                  onChange={(e) => setAssignmentType(e.target.value as "homework" | "quiz")}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                >
                  <option value="homework">{t.teacher.asgTypeHomework}</option>
                  <option value="quiz">{t.teacher.asgTypeQuiz}</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.asgMaxScoreLabel}
                </label>
                <input
                  type="number"
                  min={10}
                  max={500}
                  value={maxScore}
                  onChange={(e) => setMaxScore(Number(e.target.value) || 100)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">
                {t.teacher.asgTitleLabel}
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t.teacher.asgTitlePlaceholder}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">
                {t.teacher.asgInstructionsLabel}
              </label>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t.teacher.asgInstructionsPlaceholder}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.asgDueDateLabel}
                </label>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.asgAttachmentLabel}
                </label>
                <select
                  value={attachmentKey}
                  onChange={(e) => setAttachmentKey(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                >
                  <option value="">{t.teacher.asgNoAttachment}</option>
                  {materials.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.filename}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {questions.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                <p className="mb-1.5 font-semibold text-slate-800">
                  {t.teacher.asgQuestionsTitle} ({questions.length})
                </p>
                <ul className="space-y-1.5 text-slate-600">
                  {questions.map((q, idx) => (
                    <li key={q.id} className="rounded-lg bg-white p-2">
                      <span className="font-semibold text-indigo-700">
                        Q{idx + 1} ({q.points} {t.teacher.asgPointsUnit}):
                      </span>{" "}
                      {q.prompt}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {rubric.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                <p className="mb-1.5 font-semibold text-slate-800">{t.teacher.asgRubricTitle}</p>
                <ul className="space-y-1 text-slate-600">
                  {rubric.map((r, idx) => (
                    <li key={idx}>
                      • <span className="font-medium text-slate-800">{r.criterion}</span> (
                      {r.maxPoints} {t.teacher.asgPointsUnit}): {r.description}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {asgNotice && (
              <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
                {asgNotice}
              </p>
            )}
            {asgError && <p className="text-xs font-medium text-rose-600">{asgError}</p>}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={savingAsg || !title.trim() || !selectedClassId}
                onClick={() => void handleSaveAssignment(null, "draft")}
                className="flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {t.teacher.asgSaveDraftBtn}
              </button>
              <button
                type="submit"
                disabled={savingAsg || !title.trim() || !selectedClassId}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{t.teacher.asgPublishBtn}</span>
              </button>
            </div>
          </form>
        </section>

        {/* Right: Class Assignments List & Submissions Inspector */}
        <div className="space-y-6 xl:col-span-7">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <h3 className="mb-3 text-base font-semibold text-slate-900">
              {t.teacher.gradingTitle}
            </h3>
            {loadError && (
              <InlineErrorAlert
                message={loadError}
                retryLabel={t.common.retry}
                onRetry={() => void loadAssignments(selectedClassId)}
                className="mb-3"
              />
            )}
            {actionError && (
              <InlineErrorAlert
                message={actionError}
                dismissLabel={t.common.dismiss}
                onDismiss={() => setActionError(null)}
                className="mb-3"
              />
            )}
            {loading ? (
              <p className="text-xs text-slate-500">{t.common.loading}</p>
            ) : assignments.length === 0 && !loadError ? (
              <p className="rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-500">
                {t.teacher.asgEmptyList}
              </p>
            ) : (
              <div className="space-y-3">
                {assignments.map((asg) => (
                  <div
                    key={asg.id}
                    className={`rounded-xl border p-4 transition ${
                      activeAssignment?.id === asg.id
                        ? "border-indigo-400 bg-indigo-50/30"
                        : "border-slate-200 bg-slate-50/50"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          {statusBadge(asg.status)}
                          <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                            {asg.assignmentType === "quiz"
                              ? t.teacher.asgTypeQuiz
                              : t.teacher.asgTypeHomework}
                          </span>
                          <span className="text-xs text-slate-500 tabular-nums">
                            {t.common.maxScore}: {asg.maxScore}
                          </span>
                        </div>
                        <h4 className="mt-1.5 text-sm font-semibold text-slate-900">
                          {pick(asg.titleZh, asg.titleEn)}
                        </h4>
                        <p className="mt-1 text-xs text-slate-600">
                          {pick(asg.descriptionZh, asg.descriptionEn)}
                        </p>
                        {(asg.textbookTitle ||
                          asg.chapterTitle ||
                          (asg.knowledgePoints && asg.knowledgePoints.length > 0)) && (
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            {(asg.textbookTitle || asg.chapterTitle) && (
                              <span className="rounded-md bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700">
                                {[asg.textbookTitle, asg.chapterTitle].filter(Boolean).join(" · ")}
                              </span>
                            )}
                            {(asg.knowledgePoints ?? []).map((kp) => (
                              <span
                                key={kp}
                                className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-700"
                              >
                                {kp}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        {asg.status === "draft" && (
                          <button
                            type="button"
                            disabled={busyAssignmentId === asg.id}
                            onClick={() => void handleStatusQuickChange(asg, "published")}
                            className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            {t.teacher.asgPublishBtn}
                          </button>
                        )}
                        {asg.status === "published" && (
                          <button
                            type="button"
                            disabled={busyAssignmentId === asg.id}
                            onClick={() => void handleStatusQuickChange(asg, "closed")}
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                          >
                            {t.teacher.asgCloseBtn}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyAssignmentId === asg.id}
                          onClick={() => startEditAssignment(asg)}
                          className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={busyAssignmentId === asg.id}
                          onClick={() => void handleDeleteAssignment(asg.id)}
                          className="rounded-lg border border-slate-200 bg-white p-1.5 text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2.5 text-xs">
                      <span className="text-slate-500 tabular-nums">
                        {t.common.dueDate}: {formatLocalDate(asg.dueAt, locale)} ·{" "}
                        {t.teacher.submittedProgress}: {asg.submittedCount ?? 0}/
                        {asg.totalStudents ?? 0}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleInspectSubmissions(asg)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        <span>{t.teacher.asgInspectSubmissionsBtn}</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Submissions & One-Click AI Grading Panel */}
          {activeAssignment && (
            <section className="rounded-2xl border border-indigo-200 bg-white p-5 shadow-2xs">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    {t.teacher.subPanelTitle}
                  </h3>
                  <p className="text-xs text-indigo-600">
                    {pick(activeAssignment.titleZh, activeAssignment.titleEn)} ({t.common.maxScore}:{" "}
                    {activeAssignment.maxScore})
                  </p>
                </div>
                {gradeNotice && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" />
                    {gradeNotice}
                  </span>
                )}
              </div>

              {loadingSubs ? (
                <p className="text-xs text-slate-500">{t.common.loading}</p>
              ) : submissions.length === 0 ? (
                <p className="text-xs text-slate-500">{t.teacher.subEmptyList}</p>
              ) : (
                <div className="space-y-4">
                  {submissions.map((sub) => {
                    const isVirtualPending = sub.id.startsWith("pending_");
                    const aiSug = aiSuggestions[sub.id];
                    return (
                      <div
                        key={sub.id}
                        className="rounded-xl border border-slate-200 bg-slate-50/60 p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-semibold text-slate-900">
                              {pick(sub.studentName, sub.studentNameEn)}
                            </p>
                            <p className="text-[11px] text-slate-500">
                              {sub.status === "graded"
                                ? t.common.submissionGraded
                                : sub.status === "submitted"
                                  ? t.common.submissionSubmitted
                                  : sub.status === "late"
                                    ? t.common.submissionLate
                                    : t.common.submissionPending}
                            </p>
                          </div>
                          {!isVirtualPending && (
                            <button
                              type="button"
                              disabled={aiGradingSubId === sub.id}
                              onClick={() => void handleOneClickAIGrade(sub)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-indigo-600 to-sky-600 px-3 py-1.5 text-xs font-medium text-white shadow-2xs hover:opacity-95 disabled:opacity-50"
                            >
                              <Sparkles className="h-3.5 w-3.5" />
                              <span>
                                {aiGradingSubId === sub.id
                                  ? t.teacher.subAiGradingBtn
                                  : t.teacher.subAiGradeBtn}
                              </span>
                            </button>
                          )}
                        </div>

                        <div className="mt-2.5 rounded-lg bg-white p-3 text-xs text-slate-700">
                          <p className="mb-1 text-[11px] font-semibold text-slate-400">
                            {t.teacher.subStudentAnswerLabel}
                          </p>
                          <p className="whitespace-pre-wrap">
                            {sub.content || t.teacher.subNoContent}
                          </p>
                        </div>

                        {/* AI Grading Insights */}
                        {aiSug && (
                          <div className="mt-2.5 rounded-lg border border-indigo-100 bg-indigo-50/50 p-3 text-xs">
                            <div className="mb-1.5 flex items-center justify-between">
                              <span className="inline-flex items-center gap-1 font-semibold text-indigo-800 tabular-nums">
                                <Sparkles className="h-3.5 w-3.5" />
                                {t.teacher.subAiSuggestionBadge}: {aiSug.suggestedScore}/
                                {aiSug.maxScore}
                              </span>
                              {import.meta.env.DEV && (
                                <span className="font-mono text-[10px] text-indigo-500">
                                  {aiSug.provider}
                                </span>
                              )}
                            </div>
                            <div className="grid gap-2 sm:grid-cols-3">
                              <div>
                                <p className="font-semibold text-emerald-700">
                                  {t.teacher.subStrengthsLabel}
                                </p>
                                <ul className="mt-0.5 space-y-0.5 text-[11px] text-slate-700">
                                  {aiSug.strengths.map((s, i) => (
                                    <li key={i}>• {s}</li>
                                  ))}
                                </ul>
                              </div>
                              <div>
                                <p className="font-semibold text-amber-700">
                                  {t.teacher.subWeaknessesLabel}
                                </p>
                                <ul className="mt-0.5 space-y-0.5 text-[11px] text-slate-700">
                                  {aiSug.weaknesses.map((w, i) => (
                                    <li key={i}>• {w}</li>
                                  ))}
                                </ul>
                              </div>
                              <div>
                                <p className="font-semibold text-rose-700">
                                  {t.teacher.subKnowledgeGapsLabel}
                                </p>
                                <ul className="mt-0.5 space-y-0.5 text-[11px] text-slate-700">
                                  {aiSug.knowledgeGaps.map((g, i) => (
                                    <li key={i}>• {g}</li>
                                  ))}
                                </ul>
                              </div>
                            </div>
                          </div>
                        )}

                        {/* Editable Grade & Feedback Confirmation */}
                        {!isVirtualPending && (
                          <div className="mt-3 grid gap-2 sm:grid-cols-4">
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-slate-600">
                                {t.teacher.subScoreLabel} (0–{activeAssignment.maxScore})
                              </label>
                              <input
                                type="number"
                                min={0}
                                max={activeAssignment.maxScore}
                                value={draftScores[sub.id] ?? ""}
                                onChange={(e) =>
                                  setDraftScores((prev) => ({ ...prev, [sub.id]: e.target.value }))
                                }
                                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm font-semibold"
                              />
                            </div>
                            <div className="sm:col-span-3">
                              <label className="mb-1 block text-[11px] font-medium text-slate-600">
                                {t.teacher.subFeedbackLabel}
                              </label>
                              <div className="flex gap-2">
                                <input
                                  type="text"
                                  value={draftFeedbacks[sub.id] ?? ""}
                                  onChange={(e) =>
                                    setDraftFeedbacks((prev) => ({
                                      ...prev,
                                      [sub.id]: e.target.value,
                                    }))
                                  }
                                  placeholder={t.teacher.subFeedbackPlaceholder}
                                  className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs"
                                />
                                <button
                                  type="button"
                                  disabled={
                                    savingGradeSubId === sub.id || !draftScores[sub.id]?.trim()
                                  }
                                  onClick={() => void handleConfirmGrade(sub)}
                                  className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                                >
                                  {savingGradeSubId === sub.id
                                    ? t.common.saving
                                    : t.teacher.subConfirmGradeBtn}
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
