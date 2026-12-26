import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Eye,
  FileEdit,
  FilePlus2,
  FileText,
  FolderOpen,
  Layers,
  LayoutList,
  Loader2,
  Paperclip,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type SubmitEvent } from "react";
import type {
  AgentFocusedEntity,
  AssignmentQuestion,
  ClientAISettings,
  K12Stage,
  LessonPlanExercise,
  LessonPlanFlowStep,
  LessonPlanItem,
  LessonPlanLayeredData,
  LessonPlanToAssignmentDraft,
  LessonPlanClassContextSummary,
  RemediationLessonContext,
  SchoolClassSummary,
  StorageObjectSummary,
  TextbookDocumentItem,
} from "../../../shared/types";
import { useWorkspaceDraftConsumer } from "../../agent/useWorkspaceDraftConsumer";
import { AiPrefillBanner } from "../agent/AiPrefillBanner";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig, saveClientAISettings } from "../../lib/ai-settings";
import { type AIDegradationInfo, extractAIDegradation } from "../../lib/ai-settings-api";
import { AIFallbackBanner } from "../AIFallbackBanner";
import { AIProviderModal } from "../AIProviderModal";
import {
  createLessonPlan,
  deleteLessonPlan,
  fetchDocumentsApi,
  generateLessonPlanAI,
  listLessonPlans,
  registerAndParseDocumentApi,
  reparseDocumentApi,
  updateLessonPlan,
  uploadStorageMaterial,
} from "../../lib/api";
import { maybePreparseFileInBrowser } from "../../lib/client-doc-parser";
import { formatGradeLevel, formatLocalDateTime } from "../../lib/datetime";
import { getLocalizedErrorInfo, getLocalizedErrorMessage, type LocalizedErrorInfo } from "../../lib/errors";
import { restoreRecycleBinItem } from "../../lib/recycle-bin-api";
import { useTeacherDraftGuard } from "../../hooks/useTeacherDraftGuard";
import { DraftRecoveryBanner } from "./DraftRecoveryBanner";
import { toast } from "sonner";
import { isAbortError } from "../../lib/useAsyncResource";
import { TextbookChapterSelector } from "../textbooks/TextbookChapterSelector";
import type { TextbookPrepLaunchPayload } from "../textbooks/TextbookLibraryPanel";
import { useConfirm } from "../ui/ConfirmDialog";
import { Sheet } from "../ui/Sheet";
import { FileUploadDropzone } from "../ui/FileUploadDropzone";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { EmptyState } from "../ui/EmptyState";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";
import { InlineAIPolishTextarea } from "../common/InlineAIPolishTextarea";
import { LessonPlanRichEditor } from "./LessonPlanRichEditor";
import {
  extractStructuredFieldsFromMarkdown,
  hasRichDocMarker,
  lessonPlanToMarkdown,
  stripRichDocMarker,
  withRichDocMarker,
} from "../../lib/lesson-plan-document";
import {
  formatRemediationAdditionalContext,
  normalizeRemediationContext,
} from "../../lib/remediation-context";
import { resolvePreferredClassId } from "./useSelectedClassId";

export function resolveInitialLessonPrepClass(
  classes: ReadonlyArray<SchoolClassSummary>,
  controlledClassId?: string,
): { classId: string; activeClass?: SchoolClassSummary } {
  const resolvedId = resolvePreferredClassId({
    classes,
    preferredClassId: controlledClassId,
  });
  const activeClass = resolvedId ? classes.find((c) => c.id === resolvedId) : undefined;
  return { classId: resolvedId, activeClass };
}

const VALID_ASSIGNMENT_QUESTION_TYPES = new Set<AssignmentQuestion["type"]>([
  "short-answer",
  "multiple-choice",
  "problem-solving",
  "single_choice",
  "multiple_choice",
  "true_false",
  "short_answer",
  "essay",
]);

function normalizeLessonExerciseQuestionType(raw?: string): AssignmentQuestion["type"] | null {
  const trimmed = (raw ?? "").trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === "single-choice") return "single_choice";
  if (trimmed === "true-false") return "true_false";
  if (VALID_ASSIGNMENT_QUESTION_TYPES.has(trimmed as AssignmentQuestion["type"])) {
    return trimmed as AssignmentQuestion["type"];
  }
  return null;
}

export function convertLessonPlanExercisesToQuestions(
  sourceExercises: ReadonlyArray<LessonPlanExercise>,
  idSuffix = Date.now().toString(36).slice(-4),
): AssignmentQuestion[] {
  const ptsEach = sourceExercises.length > 0 ? Math.max(5, Math.floor(100 / sourceExercises.length)) : 20;
  return sourceExercises
    .filter((ex) => ex.prompt.trim().length > 0)
    .map((ex, idx) => {
      const normalizedType = normalizeLessonExerciseQuestionType(ex.type);
      const trimmedOptions = Array.isArray(ex.options)
        ? ex.options.map((opt) => String(opt).trim()).filter((opt) => opt.length > 0)
        : [];
      const trimmedAnswerKey = typeof ex.answerKey === "string" ? ex.answerKey.trim() : "";

      const question: AssignmentQuestion = {
        id: `lpq_${idx + 1}_${idSuffix}`,
        prompt: ex.hint ? `${ex.prompt}\n（提示：${ex.hint}）` : ex.prompt,
        points: ptsEach,
        type: normalizedType ?? "short-answer",
      };

      if (normalizedType) {
        if (trimmedOptions.length > 0) {
          question.options = trimmedOptions;
        }
        if (trimmedAnswerKey) {
          question.answerKey = trimmedAnswerKey;
        }
        if (typeof ex.allowMultiple === "boolean") {
          question.allowMultiple = ex.allowMultiple;
        } else if (normalizedType === "multiple_choice") {
          question.allowMultiple = true;
        }
      }

      return question;
    });
}

const LazyPdfAnnotatorViewer = lazy(() => import("../textbooks/PdfAnnotatorViewer"));

interface LessonPrepStudioProps {
  classes: SchoolClassSummary[];
  materials: StorageObjectSummary[];
  aiSettings: ClientAISettings;
  onSaveAISettings?: (next: ClientAISettings) => void;
  currentUserId?: string;
  schoolId?: string;
  onRefreshDashboard: () => Promise<void>;
  selectedClassId?: string;
  onSelectClassId?: (classId: string) => void;
  launchContext?: TextbookPrepLaunchPayload | null;
  onConsumeLaunchContext?: () => void;
  remediationContext?: RemediationLessonContext | { topic: string; classId?: string } | null;
  onConsumeRemediationContext?: () => void;
  onConvertToAssignment?: (draft: LessonPlanToAssignmentDraft) => void;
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
  onSaveAISettings,
  currentUserId,
  schoolId,
  onRefreshDashboard,
  selectedClassId: controlledClassId,
  onSelectClassId,
  launchContext,
  onConsumeLaunchContext,
  remediationContext,
  onConsumeRemediationContext,
  onConvertToAssignment,
}: LessonPrepStudioProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();

  const [plans, setPlans] = useState<LessonPlanItem[]>([]);
  const [loadingPlans, setLoadingPlans] = useState(false);
  const [plansError, setPlansError] = useState<string | null>(null);
  const [plansErrorInfo, setPlansErrorInfo] = useState<LocalizedErrorInfo | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Lesson Plan Form State
  const initialClassResolution = useMemo(
    () => resolveInitialLessonPrepClass(classes, controlledClassId),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only resolve initial form defaults on mount
    [],
  );
  const [classId, setClassId] = useState<string>(initialClassResolution.classId);
  const [textbookId, setTextbookId] = useState<string | null>(null);
  const [chapterId, setChapterId] = useState<string | null>(null);
  const [gradeLevel, setGradeLevel] = useState<number>(
    initialClassResolution.activeClass?.gradeLevel ?? 8,
  );
  const [subject, setSubject] = useState<string>(
    initialClassResolution.activeClass?.subject || t.common.defaultSubjectMath,
  );
  const lastSyncedClassIdRef = useRef<string>(initialClassResolution.classId);
  const [topic, setTopic] = useState<string>("");
  const [appliedRemediation, setAppliedRemediation] = useState<RemediationLessonContext | null>(null);
  const [aiClassContextSummary, setAiClassContextSummary] =
    useState<LessonPlanClassContextSummary | null>(null);
  const lessonPrepAgentContext = useMemo(() => {
    const activeClass = classes.find((c) => c.id === classId);
    const entities: AgentFocusedEntity[] = [];
    if (editingId) {
      entities.push({
        type: "lesson_plan",
        id: editingId,
        label: topic.trim() || subject,
        sublabel: subject,
      });
    }
    if (textbookId) {
      entities.push({
        type: "textbook",
        id: textbookId,
        label: subject,
      });
    }
    if (chapterId) {
      entities.push({
        type: "chapter",
        id: chapterId,
        label: topic.trim() || chapterId,
      });
    }
    if (!classId && entities.length === 0 && !topic.trim()) return null;
    return {
      classId: classId || undefined,
      className: activeClass ? pick(activeClass.className, activeClass.classNameEn) : undefined,
      entities,
      summary: topic.trim() ? `${subject} · ${topic.trim()}` : undefined,
    };
  }, [classes, classId, editingId, topic, subject, textbookId, chapterId, pick]);
  const [durationMinutes, setDurationMinutes] = useState<number>(45);
  const [notes, setNotes] = useState<string>("");
  const [objectivesText, setObjectivesText] = useState<string>("");
  const [keyPointsText, setKeyPointsText] = useState<string>("");
  const [difficultPointsText, setDifficultPointsText] = useState<string>("");
  const [editorMode, setEditorMode] = useState<"rich" | "structured">("rich");
  const [richDocMarkdown, setRichDocMarkdown] = useState<string>("");
  const [richDocSyncKey, setRichDocSyncKey] = useState<number>(0);
  const [richDocTouched, setRichDocTouched] = useState<boolean>(false);

  const lessonDraftConsumer = useWorkspaceDraftConsumer({
    sourceId: "teacher-lesson-prep",
    contextLayer: lessonPrepAgentContext,
    targetTab: "lesson-prep",
    formKeys: ["lesson_plan"],
    captureSnapshot: () => ({
      classId,
      gradeLevel,
      subject,
      topic,
      durationMinutes,
      notes,
      objectivesText,
      keyPointsText,
      difficultPointsText,
    }),
    restoreSnapshot: (snap) => {
      setClassId(snap.classId);
      setGradeLevel(snap.gradeLevel);
      setSubject(snap.subject);
      setTopic(snap.topic);
      setDurationMinutes(snap.durationMinutes);
      setNotes(snap.notes);
      setObjectivesText(snap.objectivesText);
      setKeyPointsText(snap.keyPointsText);
      setDifficultPointsText(snap.difficultPointsText);
    },
    onApplyDraft: (values) => {
      if (typeof values.classId === "string" && values.classId.trim()) {
        setClassId(values.classId.trim());
        onSelectClassId?.(values.classId.trim());
      }
      if (typeof values.gradeLevel === "number" && Number.isFinite(values.gradeLevel)) {
        setGradeLevel(values.gradeLevel);
      }
      if (typeof values.subject === "string" && values.subject.trim()) {
        setSubject(values.subject.trim());
      }
      if (typeof values.topic === "string" && values.topic.trim()) {
        setTopic(values.topic.trim());
      }
      if (typeof values.durationMinutes === "number" && Number.isFinite(values.durationMinutes)) {
        setDurationMinutes(values.durationMinutes);
      }
      if (typeof values.notes === "string") {
        setNotes(values.notes);
      }
      if (Array.isArray(values.objectives)) {
        setObjectivesText(values.objectives.map(String).join("\n"));
      } else if (typeof values.objectives === "string") {
        setObjectivesText(values.objectives);
      }
      if (Array.isArray(values.keyPoints)) {
        setKeyPointsText(values.keyPoints.map(String).join("\n"));
      } else if (typeof values.keyPoints === "string") {
        setKeyPointsText(values.keyPoints);
      }
      if (Array.isArray(values.difficultPoints)) {
        setDifficultPointsText(values.difficultPoints.map(String).join("\n"));
      } else if (typeof values.difficultPoints === "string") {
        setDifficultPointsText(values.difficultPoints);
      }
      const nextTopic = typeof values.topic === "string" && values.topic.trim() ? values.topic.trim() : topic;
      const nextObjArr = Array.isArray(values.objectives)
        ? values.objectives.map(String)
        : typeof values.objectives === "string"
          ? values.objectives.split("\n").map((s) => s.trim()).filter(Boolean)
          : objectivesText.split("\n").map((s) => s.trim()).filter(Boolean);
      const nextKpArr = Array.isArray(values.keyPoints)
        ? values.keyPoints.map(String)
        : typeof values.keyPoints === "string"
          ? values.keyPoints.split("\n").map((s) => s.trim()).filter(Boolean)
          : keyPointsText.split("\n").map((s) => s.trim()).filter(Boolean);
      const nextDiffArr = Array.isArray(values.difficultPoints)
        ? values.difficultPoints.map(String)
        : typeof values.difficultPoints === "string"
          ? values.difficultPoints.split("\n").map((s) => s.trim()).filter(Boolean)
          : difficultPointsText.split("\n").map((s) => s.trim()).filter(Boolean);
      const nextNotes = typeof values.notes === "string" ? values.notes : notes;
      setRichDocMarkdown(
        lessonPlanToMarkdown({
          topic: nextTopic,
          objectives: nextObjArr,
          keyPoints: nextKpArr,
          difficultPoints: nextDiffArr,
          teachingFlow,
          exercises,
          layeredPlan,
          notes: nextNotes,
        }),
      );
      setRichDocSyncKey((k) => k + 1);
      return true;
    },
  });
  const [teachingFlow, setTeachingFlow] = useState<LessonPlanFlowStep[]>([]);
  const [exercises, setExercises] = useState<LessonPlanExercise[]>([]);
  const [layeredPlan, setLayeredPlan] = useState<LessonPlanLayeredData | null>(null);
  const [activeLayerTab, setActiveLayerTab] = useState<"general" | "basic" | "standard" | "challenge">("general");
  const [convertLayerFilter, setConvertLayerFilter] = useState<"all" | "foundation" | "standard" | "challenge">("all");
  const [printPlanSnapshot, setPrintPlanSnapshot] = useState<{
    subject: string;
    gradeLevel: number;
    topic: string;
    durationMinutes: number;
    objectives: string[];
    keyPoints: string[];
    difficultPoints: string[];
    teachingFlow: LessonPlanFlowStep[];
    exercises: LessonPlanExercise[];
    layeredPlan?: LessonPlanLayeredData | null;
    notes: string;
  } | null>(null);
  const [attachmentKeys, setAttachmentKeys] = useState<string[]>([]);
  const [aiMeta, setAiMeta] = useState<{ provider?: string | null; model?: string | null }>({});
  const [aiDegradation, setAiDegradation] = useState<AIDegradationInfo | null>(null);
  const [aiConfigModalOpen, setAiConfigModalOpen] = useState(false);

  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorInfo, setErrorInfo] = useState<LocalizedErrorInfo | null>(null);
  const [parsedDocsByKey, setParsedDocsByKey] = useState<Record<string, TextbookDocumentItem>>({});
  const [reparsingKey, setReparsingKey] = useState<string | null>(null);
  const [previewDocId, setPreviewDocId] = useState<string | null>(null);
  const [pendingChapterSync, setPendingChapterSync] = useState<{
    objectives: string;
    keyPoints: string;
  } | null>(null);
  const [textbookSelectorOpen, setTextbookSelectorOpen] = useState(false);
  const [metaExpanded, setMetaExpanded] = useState(false);
  const [libraryDrawerOpen, setLibraryDrawerOpen] = useState(false);
  const [linkedChapterLabel, setLinkedChapterLabel] = useState<string>("");
  const autoFilledObjectivesRef = useRef<string>("");
  const autoFilledKeyPointsRef = useRef<string>("");
  const baselineSnapshotRef = useRef<string>("");

  const serializeEditorState = useCallback(
    (override?: {
      topic?: string;
      notes?: string;
      richDocMarkdown?: string;
      objectivesText?: string;
      keyPointsText?: string;
      difficultPointsText?: string;
      teachingFlow?: LessonPlanFlowStep[];
      exercises?: LessonPlanExercise[];
      attachmentKeys?: string[];
      textbookId?: string | null;
      chapterId?: string | null;
    }) =>
      JSON.stringify({
        topic: override?.topic ?? topic,
        notes: override?.notes ?? notes,
        richDocMarkdown: override?.richDocMarkdown ?? richDocMarkdown,
        objectivesText: override?.objectivesText ?? objectivesText,
        keyPointsText: override?.keyPointsText ?? keyPointsText,
        difficultPointsText: override?.difficultPointsText ?? difficultPointsText,
        teachingFlow: override?.teachingFlow ?? teachingFlow,
        exercises: override?.exercises ?? exercises,
        attachmentKeys: override?.attachmentKeys ?? attachmentKeys,
        textbookId: override?.textbookId !== undefined ? override.textbookId : textbookId,
        chapterId: override?.chapterId !== undefined ? override.chapterId : chapterId,
      }),
    [
      attachmentKeys,
      chapterId,
      difficultPointsText,
      exercises,
      keyPointsText,
      notes,
      objectivesText,
      richDocMarkdown,
      teachingFlow,
      textbookId,
      topic,
    ],
  );

  useEffect(() => {
    if (!baselineSnapshotRef.current) {
      baselineSnapshotRef.current = serializeEditorState();
    }
  }, [serializeEditorState]);

  const hasUnsavedChanges = useCallback(() => {
    if (!baselineSnapshotRef.current) return false;
    return serializeEditorState() !== baselineSnapshotRef.current;
  }, [serializeEditorState]);

  const lessonDraftData = useMemo(
    () => ({
      classId,
      subject,
      topic,
      durationMinutes,
      gradeLevel,
      notes,
      richDocMarkdown,
      objectivesText,
      keyPointsText,
      difficultPointsText,
      teachingFlow,
      exercises,
      attachmentKeys,
      textbookId,
      chapterId,
    }),
    [
      classId,
      subject,
      topic,
      durationMinutes,
      gradeLevel,
      notes,
      richDocMarkdown,
      objectivesText,
      keyPointsText,
      difficultPointsText,
      teachingFlow,
      exercises,
      attachmentKeys,
      textbookId,
      chapterId,
    ],
  );

  const isLessonDirty = hasUnsavedChanges();
  const lessonDraftGuard = useTeacherDraftGuard({
    enabled: true,
    userId: currentUserId ?? "",
    schoolId: schoolId ?? "default",
    entityType: "lesson_plan",
    entityId: editingId ?? "new",
    data: lessonDraftData,
    isDirty: isLessonDirty,
    onRestore: (draft) => {
      if (typeof draft.classId === "string") setClassId(draft.classId);
      if (typeof draft.subject === "string") setSubject(draft.subject);
      if (typeof draft.topic === "string") setTopic(draft.topic);
      if (typeof draft.durationMinutes === "number") setDurationMinutes(draft.durationMinutes);
      if (typeof draft.gradeLevel === "number") setGradeLevel(draft.gradeLevel);
      if (typeof draft.notes === "string") setNotes(draft.notes);
      if (typeof draft.richDocMarkdown === "string") {
        setRichDocMarkdown(draft.richDocMarkdown);
        setRichDocSyncKey((k) => k + 1);
      }
      if (typeof draft.objectivesText === "string") setObjectivesText(draft.objectivesText);
      if (typeof draft.keyPointsText === "string") setKeyPointsText(draft.keyPointsText);
      if (typeof draft.difficultPointsText === "string") {
        setDifficultPointsText(draft.difficultPointsText);
      }
      if (Array.isArray(draft.teachingFlow)) setTeachingFlow(draft.teachingFlow);
      if (Array.isArray(draft.exercises)) setExercises(draft.exercises);
      if (Array.isArray(draft.attachmentKeys)) setAttachmentKeys(draft.attachmentKeys);
      if (draft.textbookId !== undefined) setTextbookId(draft.textbookId);
      if (draft.chapterId !== undefined) setChapterId(draft.chapterId);
      toast.success(t.draftGuard.restoredToast);
    },
  });

  // Material Upload State
  const [uploadMode, setUploadMode] = useState<"file" | "text">("file");
  const [filename, setFilename] = useState("");
  const [fileContent, setFileContent] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  useEffect(() => {
    if (editingId) return;
    const nextClassId =
      controlledClassId && classes.some((c) => c.id === controlledClassId)
        ? controlledClassId
        : !classId || !classes.some((c) => c.id === classId)
          ? resolvePreferredClassId({ classes, preferredClassId: controlledClassId })
          : classId;
    if (!nextClassId) return;
    if (nextClassId !== classId) {
      setClassId(nextClassId);
    }
    if (lastSyncedClassIdRef.current !== nextClassId) {
      lastSyncedClassIdRef.current = nextClassId;
      const found = classes.find((c) => c.id === nextClassId);
      if (found) {
        setGradeLevel(found.gradeLevel);
        if (found.subject) setSubject(found.subject);
      }
    }
  }, [controlledClassId, classes, editingId, classId]);

  useEffect(() => {
    if (!remediationContext) return;
    const normalized = normalizeRemediationContext(remediationContext);
    setEditingId(null);
    if (normalized.classId) {
      setClassId(normalized.classId);
      onSelectClassId?.(normalized.classId);
      const matchedClass = classes.find((c) => c.id === normalized.classId);
      if (matchedClass) {
        setGradeLevel(matchedClass.gradeLevel);
        if (matchedClass.subject) {
          setSubject(matchedClass.subject);
        }
      }
    }
    if (normalized.subject) {
      setSubject(normalized.subject);
    }
    if (normalized.textbookId !== undefined) {
      setTextbookId(normalized.textbookId ?? null);
    }
    if (normalized.chapterId !== undefined) {
      setChapterId(normalized.chapterId ?? null);
    }
    if (normalized.textbookId || normalized.chapterId) {
      setMetaExpanded(true);
    }
    setTopic(normalized.topic);
    if (normalized.knowledgePoints && normalized.knowledgePoints.length > 0) {
      setKeyPointsText((prev) =>
        prev.trim() ? prev : normalized.knowledgePoints!.join("\n"),
      );
    }
    const formattedContext = formatRemediationAdditionalContext(normalized, locale);
    if (formattedContext) {
      setNotes(formattedContext);
    }
    setAppliedRemediation(normalized);
    onConsumeRemediationContext?.();
  }, [remediationContext, onConsumeRemediationContext, onSelectClassId, classes, locale]);

  const loadPlans = useCallback(
    async (signal?: AbortSignal) => {
      setLoadingPlans(true);
      setPlansError(null);
      setPlansErrorInfo(null);
      try {
        const res = await listLessonPlans(undefined, signal);
        if (signal?.aborted) return;
        setPlans(res.lessonPlans);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        const info = getLocalizedErrorInfo(err, t, t.common.loadFailed);
        setPlansError(info.message);
        setPlansErrorInfo(info);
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

  // Fetch cached parse status for all available courseware materials
  useEffect(() => {
    const keys = materials.map((m) => m.key).filter(Boolean);
    if (keys.length === 0) return;
    const controller = new AbortController();
    void fetchDocumentsApi({ r2Keys: keys }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        const next: Record<string, TextbookDocumentItem> = {};
        for (const doc of res.documents) {
          next[doc.r2Key] = doc;
        }
        setParsedDocsByKey((prev) => ({ ...prev, ...next }));
      })
      .catch(() => {
        // Non-blocking status lookup
      });
    return () => controller.abort();
  }, [materials]);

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
    const nextTopic = chapter.code ? `${chapter.code} ${chapterTitle}` : chapterTitle;
    const nextObjectives = chapter.learningObjectives || "";
    const nextKeyPoints = chapter.keyPoints.length > 0 ? chapter.keyPoints.join("\n") : "";
    setTopic(nextTopic);
    if (nextObjectives) {
      setObjectivesText(nextObjectives);
      autoFilledObjectivesRef.current = nextObjectives;
    }
    if (nextKeyPoints) {
      setKeyPointsText(nextKeyPoints);
      autoFilledKeyPointsRef.current = nextKeyPoints;
    }
    setPendingChapterSync(null);
    const nextRichMd = lessonPlanToMarkdown({
      topic: nextTopic,
      objectives: (nextObjectives || objectivesText).split("\n").map((s) => s.trim()).filter(Boolean),
      keyPoints: (nextKeyPoints || keyPointsText).split("\n").map((s) => s.trim()).filter(Boolean),
      difficultPoints: difficultPointsText.split("\n").map((s) => s.trim()).filter(Boolean),
      teachingFlow,
      exercises,
      layeredPlan,
      notes,
    });
    setRichDocMarkdown(nextRichMd);
    setRichDocSyncKey((k) => k + 1);
    setRichDocTouched(false);
    baselineSnapshotRef.current = serializeEditorState({
      topic: nextTopic,
      richDocMarkdown: nextRichMd,
      objectivesText: nextObjectives || objectivesText,
      keyPointsText: nextKeyPoints || keyPointsText,
      textbookId: textbook.id,
      chapterId: chapter.id,
    });
    onConsumeLaunchContext?.();
  }, [
    launchContext,
    locale,
    onConsumeLaunchContext,
    serializeEditorState,
    objectivesText,
    keyPointsText,
    difficultPointsText,
    teachingFlow,
    exercises,
    layeredPlan,
    notes,
  ]);

  function resetToBlank() {
    setEditingId(null);
    setTextbookId(null);
    setChapterId(null);
    setTopic("");
    setNotes("");
    setRichDocMarkdown("");
    setRichDocSyncKey((k) => k + 1);
    setRichDocTouched(false);
    setObjectivesText("");
    setKeyPointsText("");
    setDifficultPointsText("");
    setTeachingFlow([]);
    setExercises([]);
    setLayeredPlan(null);
    setActiveLayerTab("general");
    setAttachmentKeys([]);
    setAiMeta({});
    setNotice(null);
    setError(null);
    setPendingChapterSync(null);
    autoFilledObjectivesRef.current = "";
    autoFilledKeyPointsRef.current = "";
    baselineSnapshotRef.current = serializeEditorState({
      topic: "",
      notes: "",
      richDocMarkdown: "",
      objectivesText: "",
      keyPointsText: "",
      difficultPointsText: "",
      teachingFlow: [],
      exercises: [],
      attachmentKeys: [],
      textbookId: null,
      chapterId: null,
    });
  }

  function loadPlanIntoEditor(plan: LessonPlanItem) {
    const nextObjectives = plan.objectives.join("\n");
    const nextKeyPoints = plan.keyPoints.join("\n");
    const nextDifficult = plan.difficultPoints.join("\n");
    const nextRichMd = lessonPlanToMarkdown({
      topic: plan.topic,
      subject: plan.subject,
      gradeLevel: plan.gradeLevel,
      durationMinutes: plan.durationMinutes,
      objectives: plan.objectives,
      keyPoints: plan.keyPoints,
      difficultPoints: plan.difficultPoints,
      teachingFlow: plan.teachingFlow,
      exercises: plan.differentiatedExercises,
      layeredPlan: plan.layeredPlan ?? null,
      notes: plan.notes,
    });
    setEditingId(plan.id);
    setClassId(plan.classId ?? "");
    setTextbookId(plan.textbookId ?? null);
    setChapterId(plan.chapterId ?? null);
    setGradeLevel(plan.gradeLevel);
    setSubject(plan.subject);
    setTopic(plan.topic);
    setDurationMinutes(plan.durationMinutes);
    setNotes(plan.notes);
    setRichDocMarkdown(nextRichMd);
    setRichDocSyncKey((k) => k + 1);
    setRichDocTouched(hasRichDocMarker(plan.notes));
    setObjectivesText(nextObjectives);
    setKeyPointsText(nextKeyPoints);
    setDifficultPointsText(nextDifficult);
    setTeachingFlow(plan.teachingFlow);
    setExercises(plan.differentiatedExercises);
    setLayeredPlan(plan.layeredPlan ?? null);
    setActiveLayerTab("general");
    setAttachmentKeys(plan.attachmentKeys);
    setAiMeta({ provider: plan.aiProvider, model: plan.aiModel });
    setNotice(null);
    setError(null);
    setPendingChapterSync(null);
    autoFilledObjectivesRef.current = "";
    autoFilledKeyPointsRef.current = "";
    baselineSnapshotRef.current = serializeEditorState({
      topic: plan.topic,
      notes: plan.notes,
      richDocMarkdown: nextRichMd,
      objectivesText: nextObjectives,
      keyPointsText: nextKeyPoints,
      difficultPointsText: nextDifficult,
      teachingFlow: plan.teachingFlow,
      exercises: plan.differentiatedExercises,
      attachmentKeys: plan.attachmentKeys,
      textbookId: plan.textbookId ?? null,
      chapterId: plan.chapterId ?? null,
    });
  }

  async function handleResetToBlankWithGuard() {
    if (hasUnsavedChanges()) {
      const ok = await confirm({
        title: t.teacher.unsavedDraftLeaveTitle,
        description: t.teacher.unsavedDraftLeaveDesc,
        confirmLabel: t.teacher.unsavedDraftContinueBtn,
        variant: "danger",
      });
      if (!ok) return;
    }
    resetToBlank();
  }

  async function handleLoadPlanWithGuard(plan: LessonPlanItem) {
    if (editingId === plan.id) return;
    if (hasUnsavedChanges()) {
      const ok = await confirm({
        title: t.teacher.unsavedDraftLeaveTitle,
        description: t.teacher.unsavedDraftLeaveDesc,
        confirmLabel: t.teacher.unsavedDraftContinueBtn,
        variant: "danger",
      });
      if (!ok) return;
    }
    loadPlanIntoEditor(plan);
  }

  async function handleGenerateAI() {
    if (!subject.trim() || !topic.trim()) return;
    setGenerating(true);
    setError(null);
    setErrorInfo(null);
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
        attachmentKeys: attachmentKeys.length > 0 ? attachmentKeys : undefined,
      });
      setObjectivesText(res.draft.objectives.join("\n"));
      setKeyPointsText(res.draft.keyPoints.join("\n"));
      setDifficultPointsText(res.draft.difficultPoints.join("\n"));
      setTeachingFlow(res.draft.teachingFlow);
      setExercises(res.draft.differentiatedExercises);
      setLayeredPlan(res.draft.layeredPlan ?? null);
      const generatedMd = lessonPlanToMarkdown({
        topic: topic.trim(),
        subject: subject.trim(),
        gradeLevel,
        durationMinutes,
        objectives: res.draft.objectives,
        keyPoints: res.draft.keyPoints,
        difficultPoints: res.draft.difficultPoints,
        teachingFlow: res.draft.teachingFlow,
        exercises: res.draft.differentiatedExercises,
        layeredPlan: res.draft.layeredPlan ?? null,
        notes: "",
      });
      setRichDocMarkdown(generatedMd);
      setRichDocSyncKey((k) => k + 1);
      setRichDocTouched(true);
      setAiMeta({ provider: res.provider, model: res.model });
      setAiDegradation(extractAIDegradation(res));
      setAiClassContextSummary(res.classContextSummary ?? null);
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, t.ai.errorMessage);
      setError(info.message);
      setErrorInfo(info);
    } finally {
      setGenerating(false);
    }
  }

  function handleSwitchEditorMode(nextMode: "rich" | "structured") {
    if (nextMode === editorMode) return;
    if (nextMode === "structured") {
      if (richDocTouched && richDocMarkdown.trim()) {
        const extracted = extractStructuredFieldsFromMarkdown(richDocMarkdown, {
          objectives: objectivesText.split("\n").map((s) => s.trim()).filter(Boolean),
          keyPoints: keyPointsText.split("\n").map((s) => s.trim()).filter(Boolean),
          difficultPoints: difficultPointsText.split("\n").map((s) => s.trim()).filter(Boolean),
          teachingFlow,
        });
        setObjectivesText(extracted.objectives.join("\n"));
        setKeyPointsText(extracted.keyPoints.join("\n"));
        setDifficultPointsText(extracted.difficultPoints.join("\n"));
        setTeachingFlow(extracted.teachingFlow);
        setNotes(withRichDocMarker(richDocMarkdown));
      }
    } else {
      const nextMd = lessonPlanToMarkdown({
        topic: topic.trim(),
        subject: subject.trim(),
        gradeLevel,
        durationMinutes,
        objectives: objectivesText.split("\n").map((s) => s.trim()).filter(Boolean),
        keyPoints: keyPointsText.split("\n").map((s) => s.trim()).filter(Boolean),
        difficultPoints: difficultPointsText.split("\n").map((s) => s.trim()).filter(Boolean),
        teachingFlow,
        exercises,
        layeredPlan,
        notes,
      });
      setRichDocMarkdown(nextMd);
      setRichDocSyncKey((k) => k + 1);
    }
    setEditorMode(nextMode);
  }

  async function handleSavePlan(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!subject.trim() || !topic.trim()) return;
    setSaving(true);
    setError(null);
    setErrorInfo(null);
    setNotice(null);
    try {
      const fallbackStructured = {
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
      };
      const syncedStructured =
        richDocTouched && richDocMarkdown.trim()
          ? extractStructuredFieldsFromMarkdown(richDocMarkdown, fallbackStructured)
          : fallbackStructured;
      const persistedNotes =
        richDocTouched && richDocMarkdown.trim()
          ? withRichDocMarker(richDocMarkdown)
          : notes.trim();
      const payload = {
        classId: classId || null,
        textbookId: textbookId || null,
        chapterId: chapterId || null,
        stage: inferStage(gradeLevel),
        gradeLevel,
        subject: subject.trim(),
        topic: topic.trim(),
        durationMinutes,
        objectives: syncedStructured.objectives,
        keyPoints: syncedStructured.keyPoints,
        difficultPoints: syncedStructured.difficultPoints,
        teachingFlow: syncedStructured.teachingFlow,
        differentiatedExercises: exercises,
        layeredPlan,
        attachmentKeys,
        notes: persistedNotes,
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
      setNotes(persistedNotes);
      setObjectivesText(syncedStructured.objectives.join("\n"));
      setKeyPointsText(syncedStructured.keyPoints.join("\n"));
      setDifficultPointsText(syncedStructured.difficultPoints.join("\n"));
      setTeachingFlow(syncedStructured.teachingFlow);
      lessonDraftGuard.clearDraft();
      setNotice(t.teacher.lpSavedSuccess);
      baselineSnapshotRef.current = serializeEditorState({
        notes: persistedNotes,
        objectivesText: syncedStructured.objectives.join("\n"),
        keyPointsText: syncedStructured.keyPoints.join("\n"),
        difficultPointsText: syncedStructured.difficultPoints.join("\n"),
        teachingFlow: syncedStructured.teachingFlow,
      });
      await loadPlans();
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t);
      setError(info.message);
      setErrorInfo(info);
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
      toast.success(t.recycleBin.deletedToBinToast, {
        action: {
          label: t.recycleBin.undoBtn,
          onClick: () => {
            void (async () => {
              try {
                await restoreRecycleBinItem("lesson_plan", id);
                toast.success(t.recycleBin.restoredToast);
                await loadPlans();
                await onRefreshDashboard();
              } catch (restoreErr) {
                toast.error(getLocalizedErrorMessage(restoreErr, t));
              }
            })();
          },
        },
      });
      await loadPlans();
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t);
      setError(info.message);
      setErrorInfo(info);
    }
  }

  function toggleAttachment(key: string) {
    setAttachmentKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  }

  async function handleUploadedMaterial(uploaded: { object: StorageObjectSummary; file: File }) {
    const { object, file } = uploaded;
    setUploadNotice(null);
    setUploadError(null);
    let preparsed = null;
    try {
      preparsed = await maybePreparseFileInBrowser(file);
    } catch {
      preparsed = null;
    }

    let statusText = t.teacher.uploadSuccess;
    try {
      const parsed = await registerAndParseDocumentApi({
        r2Key: object.key,
        filename: object.filename,
        mimeType: object.contentType,
        fileSize: object.size,
        sourceType: "courseware",
        classId: classId || null,
        textbookId: textbookId || null,
        chapterId: chapterId || null,
        preparsedChunks: preparsed?.chunks,
        preparsedOutline: preparsed?.outline,
        preparsedSummary: preparsed?.summaryText,
        pageCount: preparsed?.pageCount,
      });
      setParsedDocsByKey((prev) => ({ ...prev, [parsed.document.r2Key]: parsed.document }));
      if (parsed.document.parseStatus === "ready") {
        statusText =
          locale === "en"
            ? `Uploaded & parsed (${parsed.document.wordCount} words ready for AI)`
            : `已上传并解析完成（提取 ${parsed.document.wordCount} 字，可直接注入 AI 备课）`;
      } else if (parsed.document.parseStatus === "needs_ocr") {
        statusText =
          locale === "en"
            ? "Scanned PDF detected. Click Preview to run Vision OCR."
            : "检测到扫描版 PDF，点击「预览/识别」可调用视觉模型提取正文。";
      }
    } catch {
      // Non-fatal: raw file is already uploaded to object storage
    }

    setUploadNotice(statusText);
    setAttachmentKeys((prev) =>
      prev.includes(object.key) ? prev : [...prev, object.key],
    );
    await onRefreshDashboard();
  }

  async function handleReparseMaterial(mat: StorageObjectSummary) {
    setReparsingKey(mat.key);
    try {
      const parsed = await reparseDocumentApi({
        r2Key: mat.key,
        filename: mat.filename,
        mimeType: mat.contentType,
        textbookId: textbookId || undefined,
        chapterId: chapterId || undefined,
        classId: classId || undefined,
      });
      setParsedDocsByKey((prev) => ({ ...prev, [parsed.document.r2Key]: parsed.document }));
    } catch (err) {
      setUploadError(getLocalizedErrorMessage(err, t));
    } finally {
      setReparsingKey(null);
    }
  }

  function updateLayerContent(
    tier: "basic" | "standard" | "challenge",
    patch: { objectives?: string[]; teachingFlowNotes?: string },
  ) {
    setLayeredPlan((prev) => {
      const base: LessonPlanLayeredData = prev ? { ...prev } : {};
      const current = base[tier] ?? { objectives: [], teachingFlowNotes: "" };
      base[tier] = {
        objectives: patch.objectives ?? current.objectives,
        teachingFlowNotes: patch.teachingFlowNotes ?? current.teachingFlowNotes,
      };
      return base;
    });
  }

  function buildCurrentPlanSnapshot() {
    return {
      subject: subject.trim() || t.common.defaultSubjectMath,
      gradeLevel,
      topic: topic.trim() || (locale === "zh-CN" ? "未命名教案" : "Untitled Lesson Plan"),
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
      exercises,
      layeredPlan,
      notes: richDocTouched && richDocMarkdown.trim() ? withRichDocMarker(richDocMarkdown) : notes.trim(),
    };
  }

  function exportLessonPlanMarkdown(data: ReturnType<typeof buildCurrentPlanSnapshot>) {
    if (hasRichDocMarker(data.notes)) {
      const cleanBody = stripRichDocMarker(data.notes).trim();
      const metaLine = `- **学科**：${data.subject} | **年级**：${formatGradeLevel(data.gradeLevel, locale)} | **课时**：${data.durationMinutes} 分钟`;
      const content = cleanBody.startsWith("# ")
        ? `${cleanBody}\n\n---\n${metaLine}\n`
        : `# ${data.topic}\n\n${metaLine}\n\n${cleanBody}\n`;
      const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${data.topic.replace(/[\\/:*?"<>|]/g, "_")}_教案.md`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return;
    }

    const lines: string[] = [];
    lines.push(`# ${data.topic}`);
    lines.push("");
    lines.push(
      `- **学科**：${data.subject} | **年级**：${formatGradeLevel(data.gradeLevel, locale)} | **课时**：${data.durationMinutes} 分钟`,
    );
    lines.push("");
    if (data.objectives.length > 0) {
      lines.push("## 一、教学目标");
      data.objectives.forEach((o, i) => lines.push(`${i + 1}. ${o}`));
      lines.push("");
    }
    if (data.keyPoints.length > 0) {
      lines.push("## 二、教学重点");
      data.keyPoints.forEach((k) => lines.push(`- ${k}`));
      lines.push("");
    }
    if (data.difficultPoints.length > 0) {
      lines.push("## 三、教学难点");
      data.difficultPoints.forEach((d) => lines.push(`- ${d}`));
      lines.push("");
    }
    if (data.teachingFlow.length > 0) {
      lines.push("## 四、教学流程");
      data.teachingFlow.forEach((step, i) => {
        lines.push(`### ${i + 1}. ${step.phase || `环节 ${i + 1}`}（${step.durationMinutes} 分钟）`);
        lines.push(step.activity || "");
        lines.push("");
      });
    }
    if (data.layeredPlan && (data.layeredPlan.basic || data.layeredPlan.standard || data.layeredPlan.challenge)) {
      lines.push("## 五、分层教学设计（基础 / 进阶 / 挑战）");
      const tiers: Array<["basic" | "standard" | "challenge", string]> = [
        ["basic", "基础层"],
        ["standard", "进阶层"],
        ["challenge", "挑战层"],
      ];
      for (const [key, label] of tiers) {
        const tier = data.layeredPlan[key];
        if (!tier) continue;
        lines.push(`### ${label}`);
        if (tier.objectives?.length) {
          lines.push("**分层目标：**");
          tier.objectives.forEach((o) => lines.push(`- ${o}`));
        }
        if (tier.teachingFlowNotes) {
          lines.push(`**教学调整建议：** ${tier.teachingFlowNotes}`);
        }
        lines.push("");
      }
    }
    if (data.exercises.length > 0) {
      lines.push("## 六、分层练习题");
      data.exercises.forEach((ex, i) => {
        const lvl =
          ex.level === "foundation" ? "基础" : ex.level === "challenge" ? "挑战" : "进阶";
        lines.push(`${i + 1}. **[${lvl}]** ${ex.prompt}`);
        if (ex.hint) lines.push(`   - 提示：${ex.hint}`);
      });
      lines.push("");
    }
    if (data.notes) {
      lines.push("## 七、教学反思与备注");
      lines.push(data.notes);
      lines.push("");
    }

    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${data.topic.replace(/[\\/:*?"<>|]/g, "_")}_教案.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function handlePrintHandout(data: ReturnType<typeof buildCurrentPlanSnapshot>) {
    setPrintPlanSnapshot(data);
    window.setTimeout(() => {
      window.print();
    }, 80);
  }

  function handleConvertPlanToAssignment(
    planSource: {
      id?: string;
      subject: string;
      topic: string;
      textbookId?: string | null;
      chapterId?: string | null;
      keyPoints: string[];
      exercises: LessonPlanExercise[];
      objectives: string[];
    },
    layerFilter: "all" | "foundation" | "standard" | "challenge",
  ) {
    if (!onConvertToAssignment) return;
    const matched =
      layerFilter === "all"
        ? planSource.exercises
        : planSource.exercises.filter((ex) => ex.level === layerFilter);
    const sourceExercises = matched.length > 0 ? matched : planSource.exercises;
    const questions = convertLessonPlanExercisesToQuestions(sourceExercises);

    const tierSuffix =
      layerFilter === "foundation"
        ? "（基础层）"
        : layerFilter === "standard"
          ? "（进阶层）"
          : layerFilter === "challenge"
            ? "（挑战层）"
            : "";

    onConvertToAssignment({
      sourceLessonPlanId: planSource.id,
      titleZh: `${planSource.topic || "课堂练习"}${tierSuffix}作业`,
      descriptionZh: planSource.objectives.length
        ? `依据教案《${planSource.topic}》生成，围绕目标：${planSource.objectives.slice(0, 2).join("；")}`
        : `依据教案《${planSource.topic}》一键转换的课后巩固作业。`,
      subject: planSource.subject,
      textbookId: planSource.textbookId ?? null,
      chapterId: planSource.chapterId ?? null,
      knowledgePoints: planSource.keyPoints.slice(0, 5),
      questions,
      layerFilter,
    });
  }

  function updateFlowStep(idx: number, patch: Partial<LessonPlanFlowStep>) {
    setTeachingFlow((prev) => prev.map((step, i) => (i === idx ? { ...step, ...patch } : step)));
  }

  function moveFlowStep(idx: number, delta: -1 | 1) {
    setTeachingFlow((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  }

  function updateExercise(idx: number, patch: Partial<LessonPlanExercise>) {
    setExercises((prev) => prev.map((ex, i) => (i === idx ? { ...ex, ...patch } : ex)));
  }

  async function handleUploadMaterial(e: SubmitEvent<HTMLFormElement>) {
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
    <div className="space-y-4">
      <AiPrefillBanner
        appliedDraft={lessonDraftConsumer.appliedDraft}
        canUndo={lessonDraftConsumer.canUndo}
        onUndo={lessonDraftConsumer.undoDraft}
        onDismiss={lessonDraftConsumer.dismissBanner}
      />
      <div className="print-hidden">
        {/* Full-Width Immersive Lesson Plan Canvas (Rich Text Editor as Single Visual Focal Point) */}
        <section
          data-testid="lesson-prep-editor-canvas"
          className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs sm:p-5"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <Sparkles className="h-4 w-4 shrink-0 text-[var(--role-primary)]" />
              <h2 className="truncate text-sm font-semibold text-[var(--ink-primary)] sm:text-base">
                {t.teacher.lpStudioTitle}
              </h2>
              <span className="hidden rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] sm:inline-flex">
                {formatGradeLevel(gradeLevel, locale)} · {subject || t.common.defaultSubjectMath} · {durationMinutes}
                {t.teacher.lpMinutesUnit}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="lesson-prep-meta-toggle"
                aria-expanded={metaExpanded}
                onClick={() => setMetaExpanded((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                  metaExpanded
                    ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                    : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>{locale === "zh-CN" ? "课程信息与教材" : "Course & Textbook"}</span>
                {metaExpanded ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                data-testid="lesson-prep-library-drawer-trigger"
                onClick={() => setLibraryDrawerOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>
                  {locale === "zh-CN" ? "教案库与素材" : "Plans & Materials"}
                  {plans.length > 0 ? ` (${plans.length})` : ""}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void handleResetToBlankWithGuard()}
                className="inline-flex items-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t.teacher.lpNewBlankBtn}</span>
              </button>
            </div>
          </div>

          <form onSubmit={handleSavePlan} className="space-y-3">
            {lessonDraftGuard.pendingDraft && (
              <DraftRecoveryBanner
                savedAt={lessonDraftGuard.pendingDraft.savedAt}
                onRestore={lessonDraftGuard.restorePendingDraft}
                onDiscard={() => {
                  lessonDraftGuard.discardPendingDraft();
                  toast.info(t.draftGuard.discardedToast);
                }}
                testIdPrefix="lesson-prep-draft"
              />
            )}
            {lessonDraftGuard.draftSavedAt && isLessonDirty && (
              <p className="text-[11px] text-[var(--ink-muted)]" data-testid="lesson-prep-draft-hint">
                {t.draftGuard.savedAtHint.replace(
                  "{time}",
                  formatLocalDateTime(lessonDraftGuard.draftSavedAt, locale),
                )}
              </p>
            )}
            {/* 班级学情与补救错题依据摘要条 */}
            {(appliedRemediation || aiClassContextSummary) && (
              <div
                data-testid="lesson-prep-class-context-summary"
                className="rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/50 px-3.5 py-2.5 text-xs text-[var(--ink-primary)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--role-soft-ink)]">
                    <Sparkles className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {locale === "zh-CN"
                        ? "已关联班级学情与高频错题依据"
                        : "Linked Class Mistake & Learning Context"}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAppliedRemediation(null);
                      setAiClassContextSummary(null);
                    }}
                    className="rounded-md px-1.5 py-0.5 text-[11px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    {locale === "zh-CN" ? "收起" : "Dismiss"}
                  </button>
                </div>

                {aiClassContextSummary && (
                  <p className="mt-1 text-[11px] text-[var(--ink-secondary)]">
                    {locale === "zh-CN"
                      ? `本次 AI 备课已自动引用本班近 30 天学情：未掌握错题 ${aiClassContextSummary.totalUnmasteredMistakes} 条（涉及 ${aiClassContextSummary.affectedStudents}/${aiClassContextSummary.totalStudents} 人），重点覆盖 ${aiClassContextSummary.weakPointNames.length} 个薄弱知识点与 ${aiClassContextSummary.frequentMistakeCount} 道高频错题。`
                      : `AI lesson generation automatically referenced ${aiClassContextSummary.totalUnmasteredMistakes} unmastered mistakes (${aiClassContextSummary.affectedStudents}/${aiClassContextSummary.totalStudents} students), ${aiClassContextSummary.weakPointNames.length} weak points, and ${aiClassContextSummary.frequentMistakeCount} frequent mistakes.`}
                  </p>
                )}

                {appliedRemediation && (
                  <div className="mt-1.5 space-y-1 text-[11px] text-[var(--ink-secondary)]">
                    {appliedRemediation.sourceLabel && (
                      <p>
                        <span className="font-medium text-[var(--ink-primary)]">
                          {locale === "zh-CN" ? "补救来源：" : "Source: "}
                        </span>
                        {appliedRemediation.sourceLabel}
                        {appliedRemediation.frequentMistakes &&
                        appliedRemediation.frequentMistakes.length > 0
                          ? locale === "zh-CN"
                            ? `（已带入 ${appliedRemediation.frequentMistakes.length} 道完整错题题干与干扰项）`
                            : ` (${appliedRemediation.frequentMistakes.length} full mistake items attached)`
                          : ""}
                      </p>
                    )}
                    {((appliedRemediation.knowledgePoints &&
                      appliedRemediation.knowledgePoints.length > 0) ||
                      (aiClassContextSummary && aiClassContextSummary.weakPointNames.length > 0)) && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {Array.from(
                          new Set([
                            ...(appliedRemediation.knowledgePoints ?? []),
                            ...(aiClassContextSummary?.weakPointNames ?? []),
                          ]),
                        )
                          .slice(0, 6)
                          .map((kp) => (
                            <span
                              key={kp}
                              className="rounded-md border border-[var(--role-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--role-soft-ink)]"
                            >
                              {kp}
                            </span>
                          ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Collapsible Metadata & Textbook Binding Drawer-in-Place */}
            {metaExpanded && (
              <div
                data-testid="lesson-prep-meta-panel"
                className="space-y-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/45 p-3"
              >
            {/* Collapsible Textbook & Chapter Binding */}
            <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)]">
              <button
                type="button"
                data-testid="lesson-prep-textbook-toggle"
                aria-expanded={textbookSelectorOpen}
                onClick={() => setTextbookSelectorOpen((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-[var(--ink-secondary)] transition hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <BookOpen className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
                  <span className="truncate font-semibold text-[var(--ink-primary)]">
                    {locale === "zh-CN" ? "关联教材与章节" : "Link Textbook & Chapter"}
                  </span>
                  <span className="truncate text-[11px] text-[var(--ink-muted)]">
                    {linkedChapterLabel
                      ? `· ${linkedChapterLabel}`
                      : textbookId || chapterId
                        ? locale === "zh-CN"
                          ? "· 已关联教材章节"
                          : "· Linked"
                        : locale === "zh-CN"
                          ? "（可选，点击展开）"
                          : "(Optional — click to expand)"}
                  </span>
                </span>
                {textbookSelectorOpen ? (
                  <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                )}
              </button>
              {textbookSelectorOpen && (
                <div className="border-t border-[var(--surface-border)] p-3">
                  <TextbookChapterSelector
                    compact
                    classId={classId || null}
                    textbookId={textbookId}
                    chapterId={chapterId}
                    onChange={({ textbookId: nextTbId, chapterId: nextChId, textbook, chapter }) => {
                      setTextbookId(nextTbId);
                      setChapterId(nextChId);
                      setPendingChapterSync(null);
                      const summaryParts: string[] = [];
                      if (textbook) {
                        summaryParts.push(pick(textbook.titleZh, textbook.titleEn));
                        setGradeLevel(textbook.gradeLevel);
                        setSubject(locale === "en" ? textbook.subjectEn : textbook.subjectZh);
                      }
                      if (chapter) {
                        const chTitle = locale === "en" ? chapter.titleEn : chapter.titleZh;
                        const fullChTitle = chapter.code ? `${chapter.code} ${chTitle}` : chTitle;
                        summaryParts.push(fullChTitle);
                        setTopic(fullChTitle);
                        const nextObj = chapter.learningObjectives || "";
                        const nextKp = chapter.keyPoints.length > 0 ? chapter.keyPoints.join("\n") : "";
                        const objIsAuto =
                          !objectivesText.trim() ||
                          objectivesText.trim() === autoFilledObjectivesRef.current.trim();
                        const kpIsAuto =
                          !keyPointsText.trim() ||
                          keyPointsText.trim() === autoFilledKeyPointsRef.current.trim();
                        if (nextObj && objIsAuto) {
                          setObjectivesText(nextObj);
                          autoFilledObjectivesRef.current = nextObj;
                        }
                        if (nextKp && kpIsAuto) {
                          setKeyPointsText(nextKp);
                          autoFilledKeyPointsRef.current = nextKp;
                        }
                        const needsPrompt =
                          (Boolean(nextObj) && !objIsAuto && objectivesText.trim() !== nextObj.trim()) ||
                          (Boolean(nextKp) && !kpIsAuto && keyPointsText.trim() !== nextKp.trim());
                        if (needsPrompt) {
                          setPendingChapterSync({ objectives: nextObj, keyPoints: nextKp });
                        }
                      }
                      setLinkedChapterLabel(summaryParts.join(" · "));
                    }}
                  />
                </div>
              )}
            </div>
            {pendingChapterSync && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <span>{t.teacher.chapterSyncPrompt}</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (pendingChapterSync.objectives) {
                        setObjectivesText(pendingChapterSync.objectives);
                        autoFilledObjectivesRef.current = pendingChapterSync.objectives;
                      }
                      if (pendingChapterSync.keyPoints) {
                        setKeyPointsText(pendingChapterSync.keyPoints);
                        autoFilledKeyPointsRef.current = pendingChapterSync.keyPoints;
                      }
                      setPendingChapterSync(null);
                    }}
                    className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700"
                  >
                    {t.teacher.chapterSyncBtn}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingChapterSync(null)}
                    className="rounded-lg border border-amber-300 bg-[var(--surface-card)] px-2 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
                  >
                    {t.common.dismiss}
                  </button>
                </div>
              </div>
            )}
            {/* Spacious 2-Column Parameter Grid (Prevents Class & Grade Select Text Truncation) */}
            <div data-testid="lesson-prep-params-grid" className="grid gap-2.5 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                  {t.teacher.selectClassLabel}
                </label>
                <select
                  value={classId}
                  title={
                    (() => {
                      const found = classes.find((c) => c.id === classId);
                      return found ? pick(found.className, found.classNameEn) : t.teacher.selectClassLabel;
                    })()
                  }
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setClassId(nextId);
                    if (nextId) onSelectClassId?.(nextId);
                    const found = classes.find((c) => c.id === nextId);
                    if (found) {
                      setGradeLevel(found.gradeLevel);
                      if (found.subject) setSubject(found.subject);
                    }
                  }}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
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
                <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                  {t.teacher.gradeLevelLabel}
                </label>
                <select
                  value={gradeLevel}
                  title={`${formatGradeLevel(gradeLevel, locale)} · ${t.stages[inferStage(gradeLevel)]}`}
                  onChange={(e) => setGradeLevel(Number(e.target.value))}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                >
                  {Array.from({ length: 12 }, (_, idx) => idx + 1).map((g) => (
                    <option key={g} value={g}>
                      {formatGradeLevel(g, locale)} · {t.stages[inferStage(g)]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                  {t.teacher.lpSubjectLabel}
                </label>
                <input
                  type="text"
                  required
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder={t.teacher.lpSubjectPlaceholder}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                  {t.teacher.lpDurationLabel}
                </label>
                <input
                  type="number"
                  min={15}
                  max={180}
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value) || 45)}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
              </div>
            </div>
              </div>
            )}

            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex-1">
                <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                  {t.teacher.lpTopicLabel}
                </label>
                <input
                  type="text"
                  required
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  placeholder={t.teacher.lpTopicPlaceholder}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 py-1.5 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
              </div>
              <button
                type="button"
                disabled={generating || !subject.trim() || !topic.trim()}
                onClick={() => void handleGenerateAI()}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-1.5 text-sm font-medium text-white shadow-xs transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4" />
                <span>{generating ? t.teacher.lpGeneratingBtn : t.teacher.lpGenerateBtn}</span>
              </button>
            </div>

            <AIFallbackBanner
              degraded={aiDegradation?.degraded}
              reason={aiDegradation?.reason}
              provider={aiDegradation?.provider}
              model={aiDegradation?.model}
              canConfigure
              onOpenConfig={() => setAiConfigModalOpen(true)}
            />

            {aiConfigModalOpen && (
              <AIProviderModal
                open={aiConfigModalOpen}
                onClose={() => setAiConfigModalOpen(false)}
                providersData={null}
                aiSettings={aiSettings}
                onSaveSettings={(next) => {
                  if (onSaveAISettings) {
                    onSaveAISettings(next);
                  } else {
                    saveClientAISettings(next, currentUserId);
                  }
                }}
              />
            )}

            {/* 编辑器视图模式切换（默认：富文本 AI 教案编辑器；支持无缝切换结构化字段） */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-3 py-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-primary)]">
                <FileEdit className="h-3.5 w-3.5 text-[var(--role-accent-fg)]" aria-hidden="true" />
                <span>{locale === "zh-CN" ? "教案正文编辑器" : "Lesson Plan Editor"}</span>
                <span className="hidden text-[11px] font-normal text-[var(--ink-muted)] sm:inline">
                  {editorMode === "rich"
                    ? locale === "zh-CN"
                      ? "· 支持富文本排版、划词 AI 与 / 斜杠生成"
                      : "· Rich text, selection AI & / slash commands"
                    : locale === "zh-CN"
                      ? "· 结构化字段与分层练习微调"
                      : "· Structured fields & layered exercises"}
                </span>
              </div>
              <div
                role="tablist"
                aria-label={locale === "zh-CN" ? "教案编辑模式" : "Lesson editor mode"}
                className="inline-flex rounded-lg bg-[var(--surface-card)] p-0.5 shadow-2xs ring-1 ring-[var(--surface-border)]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={editorMode === "rich"}
                  data-testid="lesson-editor-mode-rich"
                  onClick={() => handleSwitchEditorMode("rich")}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    editorMode === "rich"
                      ? "bg-[var(--role-primary)] text-white"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <FileEdit className="h-3 w-3" aria-hidden="true" />
                  <span>{locale === "zh-CN" ? "富文本教案" : "Rich Editor"}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editorMode === "structured"}
                  data-testid="lesson-editor-mode-structured"
                  onClick={() => handleSwitchEditorMode("structured")}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    editorMode === "structured"
                      ? "bg-[var(--role-primary)] text-white"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <LayoutList className="h-3 w-3" aria-hidden="true" />
                  <span>{locale === "zh-CN" ? "结构化字段" : "Structured"}</span>
                </button>
              </div>
            </div>

            {editorMode === "rich" ? (
              <LessonPlanRichEditor
                markdown={richDocMarkdown}
                syncKey={richDocSyncKey}
                onChange={(nextMd) => {
                  setRichDocMarkdown(nextMd);
                  setRichDocTouched(true);
                }}
                context={{
                  subject: subject.trim() || t.common.defaultSubjectMath,
                  gradeLevel,
                  topic: topic.trim(),
                  durationMinutes,
                }}
                aiSettings={aiSettings}
                userId={currentUserId}
                disabled={saving}
              />
            ) : (
              <div className="space-y-3">
            {/* Layered Lesson Plan Tabs (General / Basic / Standard / Challenge) */}
            <div className="rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/45 px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--role-soft-ink)]">
                  <Layers className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                  <span>{locale === "zh-CN" ? "分层教学视图" : "Layered Lesson Plan View"}</span>
                </div>
                <div className="inline-flex rounded-lg bg-[var(--surface-card)] p-0.5 shadow-2xs ring-1 ring-[var(--surface-border)]">
                  {(
                    [
                      { id: "general", zh: "通用", en: "General" },
                      { id: "basic", zh: "基础", en: "Basic" },
                      { id: "standard", zh: "进阶", en: "Standard" },
                      { id: "challenge", zh: "挑战", en: "Challenge" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveLayerTab(tab.id)}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                        activeLayerTab === tab.id
                          ? "bg-[var(--role-primary)] text-white"
                          : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {locale === "zh-CN" ? tab.zh : tab.en}
                    </button>
                  ))}
                </div>
              </div>

              {activeLayerTab !== "general" && (
                <div className="mt-3 grid gap-3 md:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-secondary)]">
                      {locale === "zh-CN"
                        ? `${activeLayerTab === "basic" ? "基础层" : activeLayerTab === "standard" ? "进阶层" : "挑战层"}教学目标（每行一条）`
                        : `${activeLayerTab} tier objectives (one per line)`}
                    </label>
                    <textarea
                      rows={3}
                      value={(layeredPlan?.[activeLayerTab]?.objectives ?? []).join("\n")}
                      onChange={(e) =>
                        updateLayerContent(activeLayerTab, {
                          objectives: e.target.value
                            .split("\n")
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                      placeholder={
                        locale === "zh-CN"
                          ? "输入该层级学生的具体达成目标..."
                          : "Enter tier-specific learning objectives..."
                      }
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] p-2.5 text-xs leading-relaxed focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[var(--ink-secondary)]">
                      {locale === "zh-CN"
                        ? `${activeLayerTab === "basic" ? "基础层" : activeLayerTab === "standard" ? "进阶层" : "挑战层"}教学流程调整备注`
                        : `${activeLayerTab} tier teaching flow notes`}
                    </label>
                    <textarea
                      rows={3}
                      value={layeredPlan?.[activeLayerTab]?.teachingFlowNotes ?? ""}
                      onChange={(e) =>
                        updateLayerContent(activeLayerTab, {
                          teachingFlowNotes: e.target.value,
                        })
                      }
                      placeholder={
                        locale === "zh-CN"
                          ? "说明讲授节奏、脚手架提示或拓展探究要求..."
                          : "Describe pacing adjustments, scaffolding, or extension tasks..."
                      }
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] p-2.5 text-xs leading-relaxed focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Objectives, Key Points, Difficult Points */}
            <div className="grid gap-3 md:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.teacher.lpObjectivesTitle}
                </label>
                <InlineAIPolishTextarea
                  rows={4}
                  value={objectivesText}
                  onValueChange={setObjectivesText}
                  aiSettings={aiSettings}
                  polishScenario="lesson_plan"
                  contextHint={locale === "en" ? "Lesson Plan Learning Objectives" : "教案教学目标"}
                  testId="lesson-prep-objectives-polish"
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2.5 text-xs leading-relaxed focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.teacher.lpKeyPointsTitle}
                </label>
                <InlineAIPolishTextarea
                  rows={4}
                  value={keyPointsText}
                  onValueChange={setKeyPointsText}
                  aiSettings={aiSettings}
                  polishScenario="lesson_plan"
                  contextHint={locale === "en" ? "Lesson Plan Key Teaching Points" : "教案教学重点"}
                  testId="lesson-prep-keypoints-polish"
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2.5 text-xs leading-relaxed focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                  {t.teacher.lpDifficultPointsTitle}
                </label>
                <InlineAIPolishTextarea
                  rows={4}
                  value={difficultPointsText}
                  onValueChange={setDifficultPointsText}
                  aiSettings={aiSettings}
                  polishScenario="lesson_plan"
                  contextHint={locale === "en" ? "Lesson Plan Difficult Teaching Points" : "教案教学难点"}
                  testId="lesson-prep-difficult-polish"
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2.5 text-xs leading-relaxed focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
              </div>
            </div>

            {/* Editable Teaching Flow */}
            <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-3.5">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-primary)]">
                  <Clock className="h-3.5 w-3.5 text-[var(--role-soft-ink)]" />
                  <span>{t.teacher.lpTeachingFlowTitle}</span>
                </h3>
                <button
                  type="button"
                  onClick={() =>
                    setTeachingFlow((prev) => [
                      ...prev,
                      { phase: "", durationMinutes: 10, activity: "" },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                >
                  <Plus className="h-3 w-3" />
                  <span>{t.teacher.lpAddPhaseBtn}</span>
                </button>
              </div>
              {teachingFlow.length === 0 ? (
                <p className="text-[11px] text-[var(--ink-muted)]">{t.common.noData}</p>
              ) : (
                <div className="space-y-2">
                  {teachingFlow.map((step, idx) => (
                    <div
                      key={idx}
                      className="space-y-1.5 rounded-lg border border-[var(--surface-border-subtle)] bg-[var(--surface-card)] p-2.5 text-xs shadow-2xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={step.phase}
                          onChange={(e) => updateFlowStep(idx, { phase: e.target.value })}
                          placeholder={t.teacher.lpPhaseLabel}
                          className="min-w-[120px] flex-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                        />
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            min={1}
                            max={180}
                            value={step.durationMinutes}
                            onChange={(e) =>
                              updateFlowStep(idx, {
                                durationMinutes: Math.max(1, Number(e.target.value) || 5),
                              })
                            }
                            aria-label={t.teacher.lpDurationShortLabel}
                            className="w-16 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-xs font-semibold tabular-nums text-[var(--role-soft-ink)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                          />
                          <span className="text-[11px] text-[var(--ink-muted)]">{t.teacher.lpMinutesUnit}</span>
                        </div>
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveFlowStep(idx, -1)}
                            className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === teachingFlow.length - 1}
                            onClick={() => moveFlowStep(idx, 1)}
                            className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setTeachingFlow((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="rounded p-1 text-[var(--ink-muted)] hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <textarea
                        rows={2}
                        value={step.activity}
                        onChange={(e) => updateFlowStep(idx, { activity: e.target.value })}
                        placeholder={t.teacher.lpActivityLabel}
                        className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Editable Differentiated Exercises */}
            <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-3.5">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-[var(--ink-primary)]">
                  {t.teacher.lpExercisesTitle}
                </h3>
                <button
                  type="button"
                  onClick={() =>
                    setExercises((prev) => [
                      ...prev,
                      { level: "standard", prompt: "", hint: "" },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                >
                  <Plus className="h-3 w-3" />
                  <span>{t.teacher.lpAddExerciseBtn}</span>
                </button>
              </div>
              {exercises.length === 0 ? (
                <p className="text-[11px] text-[var(--ink-muted)]">{t.common.noData}</p>
              ) : (
                <div className="space-y-2">
                  {exercises.map((ex, idx) => (
                    <div
                      key={idx}
                      className="space-y-1.5 rounded-lg border border-[var(--surface-border-subtle)] bg-[var(--surface-card)] p-2.5 text-xs shadow-2xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {levelBadge(ex.level)}
                          <select
                            value={ex.level}
                            onChange={(e) =>
                              updateExercise(idx, {
                                level: e.target.value as LessonPlanExercise["level"],
                              })
                            }
                            className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]"
                          >
                            <option value="foundation">{t.teacher.lpExerciseFoundation}</option>
                            <option value="standard">{t.teacher.lpExerciseStandard}</option>
                            <option value="challenge">{t.teacher.lpExerciseChallenge}</option>
                          </select>
                        </div>
                        <button
                          type="button"
                          onClick={() => setExercises((prev) => prev.filter((_, i) => i !== idx))}
                          className="rounded p-1 text-[var(--ink-muted)] hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <textarea
                        rows={2}
                        value={ex.prompt}
                        onChange={(e) => updateExercise(idx, { prompt: e.target.value })}
                        placeholder={t.teacher.lpExercisePromptLabel}
                        className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                      />
                      <input
                        type="text"
                        value={ex.hint ?? ""}
                        onChange={(e) => updateExercise(idx, { hint: e.target.value })}
                        placeholder={t.teacher.lpExerciseHintLabel}
                        className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-[11px] text-[var(--ink-secondary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Material Attachments */}
            <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-3.5">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-primary)]">
                <Paperclip className="h-3.5 w-3.5 text-[var(--role-soft-ink)]" />
                <span>{t.teacher.lpAttachmentsTitle}</span>
              </div>
              <p className="mb-2 text-[11px] text-[var(--ink-muted)]">{t.teacher.lpAttachMaterialHint}</p>
              <div className="space-y-2">
                {materials.map((mat) => {
                  const selected = attachmentKeys.includes(mat.key);
                  const doc = parsedDocsByKey[mat.key];
                  return (
                    <div
                      key={mat.key}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs transition ${
                        selected
                          ? "border-[var(--role-primary)] bg-[var(--role-soft)]/80 text-[var(--role-soft-ink)]"
                          : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleAttachment(mat.key)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => {}}
                          className="accent-[var(--role-primary)]"
                        />
                        <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--role-soft-ink)]" />
                        <span className="truncate font-medium">{mat.filename}</span>
                        {doc ? (
                          <span
                            className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              doc.parseStatus === "ready"
                                ? "bg-emerald-100 text-emerald-800"
                                : doc.parseStatus === "needs_ocr"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-rose-100 text-rose-700"
                            }`}
                          >
                            {doc.parseStatus === "ready"
                              ? locale === "en"
                                ? `Parsed · ${doc.wordCount}w`
                                : `已就绪 · ${doc.wordCount} 字`
                              : doc.parseStatus === "needs_ocr"
                                ? locale === "en"
                                  ? "Needs OCR"
                                  : "需视觉识别"
                                : locale === "en"
                                  ? "Parse Failed"
                                  : "解析失败"}
                          </span>
                        ) : (
                          <span className="shrink-0 rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] text-[var(--ink-muted)]">
                            {locale === "en" ? "Not parsed" : "待解析"}
                          </span>
                        )}
                      </button>

                      <div className="flex shrink-0 items-center gap-1">
                        {doc && (
                          <button
                            type="button"
                            onClick={() => setPreviewDocId(doc.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--role-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                          >
                            <Eye className="h-3 w-3" />
                            <span>{locale === "en" ? "Preview" : "预览/批注"}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={reparsingKey === mat.key}
                          onClick={() => void handleReparseMaterial(mat)}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
                          title={locale === "en" ? "Parse / Retry" : "解析 / 重试"}
                        >
                          {reparsingKey === mat.key ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3 w-3" />
                          )}
                          <span>
                            {doc
                              ? locale === "en"
                                ? "Retry"
                                : "重试"
                              : locale === "en"
                                ? "Parse"
                                : "解析"}
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              {attachmentKeys.length > 0 && (
                <p className="mt-2 text-[11px] font-medium text-[var(--role-soft-ink)]">
                  {locale === "en"
                    ? `${attachmentKeys.length} courseware file(s) selected — parsed excerpts & slide notes will be injected into AI lesson prep.`
                    : `已勾选 ${attachmentKeys.length} 份课件：点击「AI 生成教案」时将自动注入已解析正文与讲稿备注。`}
                </p>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                {t.teacher.lpNotesLabel}
              </label>
              <InlineAIPolishTextarea
                rows={2}
                value={notes}
                onValueChange={setNotes}
                aiSettings={aiSettings}
                placeholder={t.teacher.lpNotesPlaceholder}
                polishScenario="lesson_plan"
                contextHint={locale === "en" ? "Lesson Plan Teaching Notes" : "教案备注与课堂反思"}
                testId="lesson-prep-notes-polish"
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
            </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-border)] pt-3">
              <div>
                {notice && (
                  <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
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
                  />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!topic.trim()}
                  onClick={() => exportLessonPlanMarkdown(buildCurrentPlanSnapshot())}
                  className="inline-flex items-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{locale === "zh-CN" ? "导出 Markdown" : "Export .md"}</span>
                </button>
                <button
                  type="button"
                  disabled={!topic.trim()}
                  onClick={() => handlePrintHandout(buildCurrentPlanSnapshot())}
                  className="inline-flex items-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
                >
                  <Printer className="h-3.5 w-3.5" />
                  <span>{locale === "zh-CN" ? "打印讲义 / PDF" : "Print / PDF"}</span>
                </button>
                {onConvertToAssignment && (
                  <div className="inline-flex items-center overflow-hidden rounded-xl border border-emerald-200 bg-emerald-50">
                    <select
                      value={convertLayerFilter}
                      onChange={(e) =>
                        setConvertLayerFilter(
                          e.target.value as "all" | "foundation" | "standard" | "challenge",
                        )
                      }
                      aria-label={locale === "zh-CN" ? "选择转为作业的练习层级" : "Exercise layer filter"}
                      className="border-r border-emerald-200 bg-transparent px-2 py-2 text-xs font-medium text-emerald-800 focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    >
                      <option value="all">{locale === "zh-CN" ? "全部练习" : "All"}</option>
                      <option value="foundation">{locale === "zh-CN" ? "仅基础" : "Basic"}</option>
                      <option value="standard">{locale === "zh-CN" ? "仅进阶" : "Standard"}</option>
                      <option value="challenge">{locale === "zh-CN" ? "仅挑战" : "Challenge"}</option>
                    </select>
                    <button
                      type="button"
                      disabled={!topic.trim()}
                      onClick={() => {
                        const snap = buildCurrentPlanSnapshot();
                        handleConvertPlanToAssignment(
                          {
                            id: editingId ?? undefined,
                            subject: snap.subject,
                            topic: snap.topic,
                            textbookId,
                            chapterId,
                            keyPoints: snap.keyPoints,
                            exercises: snap.exercises,
                            objectives: snap.objectives,
                          },
                          convertLayerFilter,
                        );
                      }}
                      className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                    >
                      <FilePlus2 className="h-3.5 w-3.5" />
                      <span>{locale === "zh-CN" ? "转为作业" : "To Assignment"}</span>
                    </button>
                  </div>
                )}
                <button
                  type="submit"
                  disabled={saving || !subject.trim() || !topic.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-sm font-medium text-white transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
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
            </div>
          </form>
        </section>
      </div>

      {/* On-Demand Slide-Over Drawer for Saved Lesson Plans & Courseware Upload */}
      <Sheet
        open={libraryDrawerOpen}
        onClose={() => setLibraryDrawerOpen(false)}
        data-testid="lesson-prep-library-drawer"
        ariaLabel={locale === "zh-CN" ? "教案库与课件素材" : "Saved Plans & Courseware"}
        maxWidthClassName="max-w-lg"
        backdropClassName="print-hidden flex justify-end bg-slate-950/45 backdrop-blur-xs"
        panelClassName="print-hidden flex h-full w-full max-w-lg flex-col border-l border-[var(--surface-border)] bg-[var(--surface-canvas)] shadow-[var(--shadow-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-inset"
      >
            <div className="flex items-center justify-between border-b border-[var(--surface-border)] bg-[var(--surface-card)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <FolderOpen className="h-4 w-4 text-[var(--role-primary)]" />
                <h2 className="text-sm font-semibold text-[var(--ink-primary)]">
                  {locale === "zh-CN" ? "教案库与课件素材" : "Saved Plans & Materials"}
                </h2>
              </div>
              <button
                type="button"
                data-testid="lesson-prep-library-drawer-close"
                onClick={() => setLibraryDrawerOpen(false)}
                aria-label={t.common.closeDialog}
                className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-5">
          <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs">
            <div className="mb-3 flex items-center gap-2">
              <BookOpen className="h-5 w-5 text-[var(--role-soft-ink)]" />
              <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                {t.teacher.lpSavedListTitle}
              </h2>
            </div>

            {plansError && (
              <InlineErrorAlert
                message={plansError}
                errorCode={plansErrorInfo?.code}
                requestId={plansErrorInfo?.requestId}
                retryLabel={t.common.retry}
                onRetry={() => void loadPlans()}
                className="mb-3"
              />
            )}

            {loadingPlans ? (
              <CardListSkeleton count={3} />
            ) : plans.length === 0 && !plansError ? (
              <EmptyState
                illustration="assignments"
                title={t.teacher.lpEmptyList}
                compact
              />
            ) : (
              <ContentFadeIn className="space-y-2.5">
                {plans.map((plan) => (
                  <div
                    key={plan.id}
                    className={`rounded-xl border p-3.5 transition ${
                      editingId === plan.id
                        ? "border-[var(--role-primary)] bg-[var(--role-soft)]/50"
                        : "border-[var(--surface-border)] bg-[var(--surface-muted)]/60"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--role-soft-ink)]">
                            {t.stages[plan.stage]} · {formatGradeLevel(plan.gradeLevel, locale)}
                          </span>
                          <span className="rounded-full bg-[var(--surface-hover)] px-2 py-0.5 text-[10px] text-[var(--ink-secondary)]">
                            {plan.subject}
                          </span>
                          <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                            {plan.durationMinutes} {t.teacher.lpMinutesUnit}
                          </span>
                        </div>
                        <p className="mt-1.5 text-sm font-semibold text-[var(--ink-primary)]">{plan.topic}</p>
                        {(plan.textbookTitle || plan.chapterTitle) && (
                          <p className="mt-1 inline-flex items-center gap-1 rounded-md bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700">
                            <BookOpen className="h-3 w-3" />
                            <span>
                              {[
                                plan.textbookTitle
                                  ? pick(plan.textbookTitle, plan.textbookTitleEn)
                                  : null,
                                plan.chapterTitle
                                  ? pick(plan.chapterTitle, plan.chapterTitleEn)
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          </p>
                        )}
                        {plan.attachmentKeys.length > 0 && (
                          <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-[var(--role-soft-ink)] tabular-nums">
                            <Paperclip className="h-3 w-3" />
                            <span>
                              {plan.attachmentKeys.length} {t.common.attachmentsUnit}
                            </span>
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {onConvertToAssignment && (
                          <button
                            type="button"
                            onClick={() =>
                              handleConvertPlanToAssignment(
                                {
                                  id: plan.id,
                                  subject: plan.subject,
                                  topic: plan.topic,
                                  textbookId: plan.textbookId,
                                  chapterId: plan.chapterId,
                                  keyPoints: plan.keyPoints,
                                  exercises: plan.differentiatedExercises,
                                  objectives: plan.objectives,
                                },
                                "all",
                              )
                            }
                            title={locale === "zh-CN" ? "一键转为作业" : "Convert to Assignment"}
                            className="rounded-lg border border-emerald-200 bg-emerald-50 p-1.5 text-emerald-700 hover:bg-emerald-100"
                          >
                            <FilePlus2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            exportLessonPlanMarkdown({
                              subject: plan.subject,
                              gradeLevel: plan.gradeLevel,
                              topic: plan.topic,
                              durationMinutes: plan.durationMinutes,
                              objectives: plan.objectives,
                              keyPoints: plan.keyPoints,
                              difficultPoints: plan.difficultPoints,
                              teachingFlow: plan.teachingFlow,
                              exercises: plan.differentiatedExercises,
                              layeredPlan: plan.layeredPlan ?? null,
                              notes: plan.notes,
                            })
                          }
                          title={locale === "zh-CN" ? "导出 Markdown" : "Export Markdown"}
                          className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void handleLoadPlanWithGuard(plan);
                            setLibraryDrawerOpen(false);
                          }}
                          title={t.teacher.lpEditBtn}
                          className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeletePlan(plan.id)}
                          title={t.teacher.lpDeleteBtn}
                          className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-1.5 text-rose-600 hover:bg-rose-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </ContentFadeIn>
            )}
          </section>

          <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Upload className="h-5 w-5 text-[var(--role-soft-ink)]" />
                <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                  {t.teacher.uploadMaterialTitle}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setUploadMode((m) => (m === "file" ? "text" : "file"))}
                className="text-[11px] font-medium text-[var(--role-soft-ink)] hover:underline"
              >
                {uploadMode === "file"
                  ? t.teacher.uploadQuickTextToggle
                  : t.teacher.uploadFileModeToggle}
              </button>
            </div>

            {uploadMode === "file" ? (
              <div className="space-y-3">
                <FileUploadDropzone
                  category="lesson-materials"
                  scopeId={classId || "general"}
                  label={t.teacher.uploadDropzoneHint}
                  onUploadingChange={setUploading}
                  onError={(msg) => setUploadError(msg)}
                  onUploaded={handleUploadedMaterial}
                />
                {uploadNotice && (
                  <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" />
                    {uploadNotice}
                  </p>
                )}
                {uploadError && <p className="text-xs font-medium text-rose-600">{uploadError}</p>}
              </div>
            ) : (
              <form onSubmit={handleUploadMaterial} className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                    {t.teacher.filenameLabel}
                  </label>
                  <input
                    type="text"
                    value={filename}
                    onChange={(e) => setFilename(e.target.value)}
                    placeholder={t.teacher.filenamePlaceholder}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                    {t.teacher.contentLabel}
                  </label>
                  <textarea
                    rows={3}
                    value={fileContent}
                    onChange={(e) => setFileContent(e.target.value)}
                    placeholder={t.teacher.contentPlaceholder}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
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
            )}
          </section>
            </div>
      </Sheet>

      {previewDocId && (
        <Suspense
          fallback={
            <div className="k12-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs">
              <div className="k12-modal-enter flex items-center gap-2 rounded-2xl bg-[var(--surface-card)] px-5 py-3 text-sm font-medium text-[var(--ink-secondary)] shadow-xl">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--role-soft-ink)]" />
                <span>{locale === "en" ? "Loading document reader..." : "正在加载课件阅读器..."}</span>
              </div>
            </div>
          }
        >
          <LazyPdfAnnotatorViewer
            documentId={previewDocId}
            onClose={() => setPreviewDocId(null)}
          />
        </Suspense>
      )}

      {/* Print-Only Structured Lesson Plan Handout */}
      {printPlanSnapshot && (
        <div className="lesson-plan-print-only p-6 text-[var(--ink-primary)]">
          <h1 className="text-2xl font-bold">{printPlanSnapshot.topic}</h1>
          <p className="mt-1 text-sm text-[var(--ink-secondary)]">
            {printPlanSnapshot.subject} · {formatGradeLevel(printPlanSnapshot.gradeLevel, locale)} ·{" "}
            {printPlanSnapshot.durationMinutes} {t.teacher.lpMinutesUnit}
          </p>
          {printPlanSnapshot.objectives.length > 0 && (
            <section className="lesson-plan-print-section mt-4">
              <h2 className="text-base font-semibold">教学目标</h2>
              <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-sm">
                {printPlanSnapshot.objectives.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ol>
            </section>
          )}
          {(printPlanSnapshot.keyPoints.length > 0 || printPlanSnapshot.difficultPoints.length > 0) && (
            <section className="lesson-plan-print-section mt-3 grid grid-cols-2 gap-4">
              <div>
                <h2 className="text-sm font-semibold">教学重点</h2>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">
                  {printPlanSnapshot.keyPoints.map((k, i) => (
                    <li key={i}>{k}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h2 className="text-sm font-semibold">教学难点</h2>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">
                  {printPlanSnapshot.difficultPoints.map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                </ul>
              </div>
            </section>
          )}
          {printPlanSnapshot.teachingFlow.length > 0 && (
            <section className="lesson-plan-print-section mt-3">
              <h2 className="text-base font-semibold">教学流程</h2>
              <div className="mt-2 space-y-2 text-sm">
                {printPlanSnapshot.teachingFlow.map((step, i) => (
                  <div key={i}>
                    <strong>
                      {i + 1}. {step.phase} ({step.durationMinutes} 分钟)
                    </strong>
                    <p className="mt-0.5 whitespace-pre-wrap text-xs text-[var(--ink-secondary)]">{step.activity}</p>
                  </div>
                ))}
              </div>
            </section>
          )}
          {printPlanSnapshot.exercises.length > 0 && (
            <section className="lesson-plan-print-section mt-3">
              <h2 className="text-base font-semibold">课堂分层练习</h2>
              <ol className="mt-1.5 list-decimal space-y-1.5 pl-5 text-sm">
                {printPlanSnapshot.exercises.map((ex, i) => (
                  <li key={i}>
                    <span className="font-semibold">
                      [{ex.level === "foundation" ? "基础" : ex.level === "challenge" ? "挑战" : "进阶"}]
                    </span>{" "}
                    {ex.prompt}
                    {ex.hint ? <div className="text-xs text-[var(--ink-muted)]">提示：{ex.hint}</div> : null}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
