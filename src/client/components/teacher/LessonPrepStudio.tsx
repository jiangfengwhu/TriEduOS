import {
  BookOpen,
  CheckCircle2,
  Clock,
  FileText,
  Paperclip,
  Pencil,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type {
  ClientAISettings,
  K12Stage,
  LessonPlanExercise,
  LessonPlanFlowStep,
  LessonPlanItem,
  SchoolClassSummary,
  StorageObjectSummary,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import {
  createLessonPlan,
  deleteLessonPlan,
  generateLessonPlanAI,
  listLessonPlans,
  updateLessonPlan,
  uploadStorageMaterial,
} from "../../lib/api";
import { formatGradeLevel } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { isAbortError } from "../../lib/useAsyncResource";
import { TextbookChapterSelector } from "../textbooks/TextbookChapterSelector";
import type { TextbookPrepLaunchPayload } from "../textbooks/TextbookLibraryPanel";
import { useConfirm } from "../ui/ConfirmDialog";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";

interface LessonPrepStudioProps {
  classes: SchoolClassSummary[];
  materials: StorageObjectSummary[];
  aiSettings: ClientAISettings;
  onRefreshDashboard: () => Promise<void>;
  launchContext?: TextbookPrepLaunchPayload | null;
  onConsumeLaunchContext?: () => void;
}

function inferStage(grade: number): K12Stage {
  if (grade <= 6) return "elementary";
  if (grade <= 9) return "middle";
  return "high";
}

export function LessonPrepStudio({
  classes,
  materials,
  aiSettings,
  onRefreshDashboard,
  launchContext,
  onConsumeLaunchContext,
}: LessonPrepStudioProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();

  const [plans, setPlans] = useState<LessonPlanItem[]>([]);
  const [loadingPlans, setLoadingPlans] = useState(false);
  const [plansError, setPlansError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Lesson Plan Form State
  const [classId, setClassId] = useState<string>(classes[0]?.id ?? "");
  const [textbookId, setTextbookId] = useState<string | null>(null);
  const [chapterId, setChapterId] = useState<string | null>(null);
  const [gradeLevel, setGradeLevel] = useState<number>(classes[0]?.gradeLevel ?? 8);
  const [subject, setSubject] = useState<string>(
    classes[0]?.subject || t.common.defaultSubjectMath,
  );
  const [topic, setTopic] = useState<string>("");
  const [durationMinutes, setDurationMinutes] = useState<number>(45);
  const [notes, setNotes] = useState<string>("");
  const [objectivesText, setObjectivesText] = useState<string>("");
  const [keyPointsText, setKeyPointsText] = useState<string>("");
  const [difficultPointsText, setDifficultPointsText] = useState<string>("");
  const [teachingFlow, setTeachingFlow] = useState<LessonPlanFlowStep[]>([]);
  const [exercises, setExercises] = useState<LessonPlanExercise[]>([]);
  const [attachmentKeys, setAttachmentKeys] = useState<string[]>([]);
  const [aiMeta, setAiMeta] = useState<{ provider?: string | null; model?: string | null }>({});

  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Material Upload State
  const [filename, setFilename] = useState("");
  const [fileContent, setFileContent] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const loadPlans = useCallback(
    async (signal?: AbortSignal) => {
      setLoadingPlans(true);
      setPlansError(null);
      try {
        const res = await listLessonPlans(undefined, signal);
        if (signal?.aborted) return;
        setPlans(res.lessonPlans);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setPlansError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      } finally {
        if (!signal?.aborted) {
          setLoadingPlans(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadPlans(controller.signal);
    return () => controller.abort();
  }, [loadPlans]);

  useEffect(() => {
    if (!launchContext) return;
    const { textbook, chapter, classId: ctxClassId } = launchContext;
    setEditingId(null);
    if (ctxClassId) setClassId(ctxClassId);
    setTextbookId(textbook.id);
    setChapterId(chapter.id);
    setGradeLevel(textbook.gradeLevel);
    setSubject(locale === "en" ? textbook.subjectEn : textbook.subjectZh);
    const chapterTitle = locale === "en" ? chapter.titleEn : chapter.titleZh;
    setTopic(chapter.code ? `${chapter.code} ${chapterTitle}` : chapterTitle);
    if (chapter.learningObjectives) {
      setObjectivesText(chapter.learningObjectives);
    }
    if (chapter.keyPoints.length > 0) {
      setKeyPointsText(chapter.keyPoints.join("\n"));
    }
    onConsumeLaunchContext?.();
  }, [launchContext, locale, onConsumeLaunchContext]);

  function resetToBlank() {
    setEditingId(null);
    setTextbookId(null);
    setChapterId(null);
    setTopic("");
    setNotes("");
    setObjectivesText("");
    setKeyPointsText("");
    setDifficultPointsText("");
    setTeachingFlow([]);
    setExercises([]);
    setAttachmentKeys([]);
    setAiMeta({});
    setNotice(null);
    setError(null);
  }

  function loadPlanIntoEditor(plan: LessonPlanItem) {
    setEditingId(plan.id);
    setClassId(plan.classId ?? "");
    setTextbookId(plan.textbookId ?? null);
    setChapterId(plan.chapterId ?? null);
    setGradeLevel(plan.gradeLevel);
    setSubject(plan.subject);
    setTopic(plan.topic);
    setDurationMinutes(plan.durationMinutes);
    setNotes(plan.notes);
    setObjectivesText(plan.objectives.join("\n"));
    setKeyPointsText(plan.keyPoints.join("\n"));
    setDifficultPointsText(plan.difficultPoints.join("\n"));
    setTeachingFlow(plan.teachingFlow);
    setExercises(plan.differentiatedExercises);
    setAttachmentKeys(plan.attachmentKeys);
    setAiMeta({ provider: plan.aiProvider, model: plan.aiModel });
    setNotice(null);
    setError(null);
  }

  async function handleGenerateAI() {
    if (!subject.trim() || !topic.trim()) return;
    setGenerating(true);
    setError(null);
    setNotice(null);
    try {
      const providerCfg = getActiveProviderRequestConfig(aiSettings);
      const res = await generateLessonPlanAI({
        ...providerCfg,
        locale,
        classId: classId || undefined,
        textbookId: textbookId || undefined,
        chapterId: chapterId || undefined,
        stage: inferStage(gradeLevel),
        gradeLevel,
        subject: subject.trim(),
        topic: topic.trim(),
        durationMinutes,
        additionalContext: notes.trim() || undefined,
      });
      setObjectivesText(res.draft.objectives.join("\n"));
      setKeyPointsText(res.draft.keyPoints.join("\n"));
      setDifficultPointsText(res.draft.difficultPoints.join("\n"));
      setTeachingFlow(res.draft.teachingFlow);
      setExercises(res.draft.differentiatedExercises);
      setAiMeta({ provider: res.provider, model: res.model });
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t, t.ai.errorMessage));
    } finally {
      setGenerating(false);
    }
  }

  async function handleSavePlan(e: FormEvent) {
    e.preventDefault();
    if (!subject.trim() || !topic.trim()) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        classId: classId || null,
        textbookId: textbookId || null,
        chapterId: chapterId || null,
        stage: inferStage(gradeLevel),
        gradeLevel,
        subject: subject.trim(),
        topic: topic.trim(),
        durationMinutes,
        objectives: objectivesText
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        keyPoints: keyPointsText
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        difficultPoints: difficultPointsText
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        teachingFlow,
        differentiatedExercises: exercises,
        attachmentKeys,
        notes: notes.trim(),
        aiProvider: aiMeta.provider ?? null,
        aiModel: aiMeta.model ?? null,
      };
      if (editingId) {
        const res = await updateLessonPlan(editingId, payload);
        setEditingId(res.lessonPlan.id);
      } else {
        const res = await createLessonPlan(payload);
        setEditingId(res.lessonPlan.id);
      }
      setNotice(t.teacher.lpSavedSuccess);
      await loadPlans();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeletePlan(id: string) {
    const ok = await confirm({
      title: t.confirm.deleteLessonPlanTitle,
      description: t.confirm.deleteLessonPlanDesc,
      variant: "danger",
    });
    if (!ok) return;
    try {
      await deleteLessonPlan(id);
      if (editingId === id) {
        resetToBlank();
      }
      setNotice(t.teacher.lpDeletedSuccess);
      await loadPlans();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    }
  }

  function toggleAttachment(key: string) {
    setAttachmentKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  }

  async function handleUploadMaterial(e: FormEvent) {
    e.preventDefault();
    if (!filename.trim() || !fileContent.trim()) return;
    setUploading(true);
    setUploadNotice(null);
    setUploadError(null);
    try {
      const res = await uploadStorageMaterial({
        category: "lesson-materials",
        scopeId: classId || "general",
        filename: filename.trim(),
        contentType: "text/markdown; charset=utf-8",
        content: fileContent.trim(),
      });
      setFilename("");
      setFileContent("");
      setUploadNotice(t.teacher.uploadSuccess);
      setAttachmentKeys((prev) => (prev.includes(res.object.key) ? prev : [...prev, res.object.key]));
      await onRefreshDashboard();
    } catch (err) {
      setUploadError(getLocalizedErrorMessage(err, t));
    } finally {
      setUploading(false);
    }
  }

  const levelBadge = (level: LessonPlanExercise["level"]) => {
    if (level === "foundation") {
      return (
        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
          {t.teacher.lpExerciseFoundation}
        </span>
      );
    }
    if (level === "challenge") {
      return (
        <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[11px] font-semibold text-purple-700">
          {t.teacher.lpExerciseChallenge}
        </span>
      );
    }
    return (
      <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-700">
        {t.teacher.lpExerciseStandard}
      </span>
    );
  };

  return (
    <div className="space-y-6">
      <div className="grid gap-6 xl:grid-cols-12">
        {/* Left: Structured AI Lesson Plan Builder */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs xl:col-span-7">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-indigo-600" />
                <h2 className="text-base font-semibold text-slate-900">{t.teacher.lpStudioTitle}</h2>
              </div>
              <p className="mt-1 text-xs text-slate-500">{t.teacher.lpStudioSubtitle}</p>
            </div>
            <button
              type="button"
              onClick={resetToBlank}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t.teacher.lpNewBlankBtn}</span>
            </button>
          </div>

          <form onSubmit={handleSavePlan} className="space-y-4">
            <TextbookChapterSelector
              classId={classId || null}
              textbookId={textbookId}
              chapterId={chapterId}
              onChange={({ textbookId: nextTbId, chapterId: nextChId, textbook, chapter }) => {
                setTextbookId(nextTbId);
                setChapterId(nextChId);
                if (textbook) {
                  setGradeLevel(textbook.gradeLevel);
                  setSubject(locale === "en" ? textbook.subjectEn : textbook.subjectZh);
                }
                if (chapter) {
                  const chTitle = locale === "en" ? chapter.titleEn : chapter.titleZh;
                  setTopic(chapter.code ? `${chapter.code} ${chTitle}` : chTitle);
                  if (chapter.learningObjectives && !objectivesText.trim()) {
                    setObjectivesText(chapter.learningObjectives);
                  }
                  if (chapter.keyPoints.length > 0 && !keyPointsText.trim()) {
                    setKeyPointsText(chapter.keyPoints.join("\n"));
                  }
                }
              }}
            />
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.selectClassLabel}
                </label>
                <select
                  value={classId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setClassId(nextId);
                    const found = classes.find((c) => c.id === nextId);
                    if (found) {
                      setGradeLevel(found.gradeLevel);
                      if (found.subject) setSubject(found.subject);
                    }
                  }}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                >
                  <option value="">—</option>
                  {classes.map((cls) => (
                    <option key={cls.id} value={cls.id}>
                      {pick(cls.className, cls.classNameEn)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.gradeLevelLabel}
                </label>
                <select
                  value={gradeLevel}
                  onChange={(e) => setGradeLevel(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                >
                  {Array.from({ length: 12 }, (_, idx) => idx + 1).map((g) => (
                    <option key={g} value={g}>
                      {formatGradeLevel(g, locale)} · {t.stages[inferStage(g)]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.lpSubjectLabel}
                </label>
                <input
                  type="text"
                  required
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder={t.teacher.lpSubjectPlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.lpDurationLabel}
                </label>
                <input
                  type="number"
                  min={15}
                  max={180}
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value) || 45)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex-1">
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.lpTopicLabel}
                </label>
                <input
                  type="text"
                  required
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  placeholder={t.teacher.lpTopicPlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
              <button
                type="button"
                disabled={generating || !subject.trim() || !topic.trim()}
                onClick={() => void handleGenerateAI()}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-sky-600 px-4 py-2 text-sm font-medium text-white shadow-xs transition hover:opacity-95 disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4" />
                <span>{generating ? t.teacher.lpGeneratingBtn : t.teacher.lpGenerateBtn}</span>
              </button>
            </div>

            {/* Objectives, Key Points, Difficult Points */}
            <div className="grid gap-3 md:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  {t.teacher.lpObjectivesTitle}
                </label>
                <textarea
                  rows={4}
                  value={objectivesText}
                  onChange={(e) => setObjectivesText(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs leading-relaxed focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  {t.teacher.lpKeyPointsTitle}
                </label>
                <textarea
                  rows={4}
                  value={keyPointsText}
                  onChange={(e) => setKeyPointsText(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs leading-relaxed focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  {t.teacher.lpDifficultPointsTitle}
                </label>
                <textarea
                  rows={4}
                  value={difficultPointsText}
                  onChange={(e) => setDifficultPointsText(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs leading-relaxed focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            {/* Teaching Flow Preview */}
            {teachingFlow.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                <h3 className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <Clock className="h-3.5 w-3.5 text-indigo-600" />
                  <span>{t.teacher.lpTeachingFlowTitle}</span>
                </h3>
                <div className="space-y-2">
                  {teachingFlow.map((step, idx) => (
                    <div
                      key={`${step.phase}-${idx}`}
                      className="flex items-start gap-3 rounded-lg bg-white p-2.5 text-xs shadow-2xs"
                    >
                      <span className="shrink-0 rounded-md bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-700">
                        {step.durationMinutes} {t.teacher.lpMinutesUnit}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-slate-900">{step.phase}</p>
                        <p className="mt-0.5 text-slate-600">{step.activity}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Differentiated Exercises Preview */}
            {exercises.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                <h3 className="mb-2.5 text-xs font-semibold text-slate-800">
                  {t.teacher.lpExercisesTitle}
                </h3>
                <div className="space-y-2">
                  {exercises.map((ex, idx) => (
                    <div key={idx} className="rounded-lg bg-white p-2.5 text-xs shadow-2xs">
                      <div className="mb-1 flex items-center gap-2">{levelBadge(ex.level)}</div>
                      <p className="text-slate-800">{ex.prompt}</p>
                      {ex.hint && <p className="mt-1 text-[11px] text-slate-500">{ex.hint}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* R2 Material Attachments */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                <Paperclip className="h-3.5 w-3.5 text-indigo-600" />
                <span>{t.teacher.lpAttachmentsTitle}</span>
              </div>
              <p className="mb-2 text-[11px] text-slate-500">{t.teacher.lpAttachMaterialHint}</p>
              <div className="flex flex-wrap gap-2">
                {materials.map((mat) => {
                  const selected = attachmentKeys.includes(mat.key);
                  return (
                    <button
                      key={mat.key}
                      type="button"
                      onClick={() => toggleAttachment(mat.key)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition ${
                        selected
                          ? "border-indigo-500 bg-indigo-50 font-medium text-indigo-700"
                          : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      <FileText className="h-3 w-3" />
                      <span className="max-w-[180px] truncate">{mat.filename}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">
                {t.teacher.lpNotesLabel}
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={t.teacher.lpNotesPlaceholder}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                {notice && (
                  <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" />
                    {notice}
                  </p>
                )}
                {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
              </div>
              <button
                type="submit"
                disabled={saving || !subject.trim() || !topic.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:opacity-50"
              >
                <Save className="h-4 w-4" />
                <span>
                  {saving
                    ? t.common.saving
                    : editingId
                      ? t.teacher.lpUpdateBtn
                      : t.teacher.lpSaveBtn}
                </span>
              </button>
            </div>
          </form>
        </section>

        {/* Right: Saved Lesson Plans & R2 Upload */}
        <div className="space-y-6 xl:col-span-5">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-3 flex items-center gap-2">
              <BookOpen className="h-5 w-5 text-indigo-600" />
              <h2 className="text-base font-semibold text-slate-900">
                {t.teacher.lpSavedListTitle}
              </h2>
            </div>

            {plansError && (
              <InlineErrorAlert
                message={plansError}
                retryLabel={t.common.retry}
                onRetry={() => void loadPlans()}
                className="mb-3"
              />
            )}

            {loadingPlans ? (
              <p className="text-xs text-slate-500">{t.common.loading}</p>
            ) : plans.length === 0 && !plansError ? (
              <p className="rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-500">
                {t.teacher.lpEmptyList}
              </p>
            ) : (
              <div className="space-y-2.5">
                {plans.map((plan) => (
                  <div
                    key={plan.id}
                    className={`rounded-xl border p-3.5 transition ${
                      editingId === plan.id
                        ? "border-indigo-400 bg-indigo-50/40"
                        : "border-slate-100 bg-slate-50/70"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                            {t.stages[plan.stage]} · {formatGradeLevel(plan.gradeLevel, locale)}
                          </span>
                          <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[10px] text-slate-700">
                            {plan.subject}
                          </span>
                          <span className="text-[11px] text-slate-500 tabular-nums">
                            {plan.durationMinutes} {t.teacher.lpMinutesUnit}
                          </span>
                        </div>
                        <p className="mt-1.5 text-sm font-semibold text-slate-900">{plan.topic}</p>
                        {(plan.textbookTitle || plan.chapterTitle) && (
                          <p className="mt-1 inline-flex items-center gap-1 rounded-md bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700">
                            <BookOpen className="h-3 w-3" />
                            <span>
                              {[plan.textbookTitle, plan.chapterTitle].filter(Boolean).join(" · ")}
                            </span>
                          </p>
                        )}
                        {plan.attachmentKeys.length > 0 && (
                          <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-indigo-600 tabular-nums">
                            <Paperclip className="h-3 w-3" />
                            <span>
                              {plan.attachmentKeys.length} {t.common.attachmentsUnit}
                            </span>
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => loadPlanIntoEditor(plan)}
                          title={t.teacher.lpEditBtn}
                          className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-100"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeletePlan(plan.id)}
                          title={t.teacher.lpDeleteBtn}
                          className="rounded-lg border border-slate-200 bg-white p-1.5 text-rose-600 hover:bg-rose-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-3 flex items-center gap-2">
              <Upload className="h-5 w-5 text-indigo-600" />
              <h2 className="text-base font-semibold text-slate-900">
                {t.teacher.uploadMaterialTitle}
              </h2>
            </div>
            <form onSubmit={handleUploadMaterial} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.filenameLabel}
                </label>
                <input
                  type="text"
                  value={filename}
                  onChange={(e) => setFilename(e.target.value)}
                  placeholder={t.teacher.filenamePlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  {t.teacher.contentLabel}
                </label>
                <textarea
                  rows={3}
                  value={fileContent}
                  onChange={(e) => setFileContent(e.target.value)}
                  placeholder={t.teacher.contentPlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
              {uploadNotice && (
                <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  {uploadNotice}
                </p>
              )}
              {uploadError && <p className="text-xs font-medium text-rose-600">{uploadError}</p>}
              <button
                type="submit"
                disabled={uploading || !filename.trim() || !fileContent.trim()}
                className="w-full rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
              >
                {uploading ? t.teacher.uploading : t.teacher.uploadButton}
              </button>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}
