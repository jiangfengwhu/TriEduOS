import {
  AlertTriangle,
  ArrowLeft,
  BellRing,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  CopyPlus,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Image as ImageIcon,
  Layers,
  ListChecks,
  Loader2,
  Lock,
  MessageSquarePlus,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Send,
  Settings2,
  Sigma,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type SubmitEvent } from "react";
import { IndexCard, Paper, Stamp, StickyNote } from "../looseleaf";
import type {
  AgentFocusedEntity,
  AIGradeSuggestion,
  AnswerReleasePolicy,
  AssignmentCategory,
  AssignmentItem,
  AssignmentLatePolicy,
  AssignmentQuestion,
  AssignmentRubricItem,
  ClassStudentSummary,
  ClassStudyGroup,
  ClientAISettings,
  GradeReleasePolicy,
  GradeReleaseStatus,
  LessonPlanToAssignmentDraft,
  MultiSelectScoringMode,
  ParseExamResponse,
  QuestionScoreItem,
  RegradeSummaryResponse,
  RubricScoreItem,
  SchoolClassSummary,
  StorageObjectSummary,
  SubmissionItem,
  TeacherCommentTemplate,
} from "../../../shared/types";
import {
  useAgentWorkspaceRefresh,
  useWorkspaceDraftConsumer,
} from "../../agent/useWorkspaceDraftConsumer";
import { AiPrefillBanner } from "../agent/AiPrefillBanner";
import { InlineContextualAgentBar } from "../agent/InlineContextualAgentBar";
import { InlineAIPolishTextarea } from "../common/InlineAIPolishTextarea";
import { useI18n } from "../../i18n/context";
import { useIsSandbox } from "../../context/SandboxContext";
import { SandboxWriteGuard } from "../SandboxWriteGuard";
import { EmptyState } from "../ui/EmptyState";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import { type AIDegradationInfo, extractAIDegradation } from "../../lib/ai-settings-api";
import { AIFallbackBanner } from "../AIFallbackBanner";
import {
  buildStorageDownloadUrl,
  cloneAssignment,
  collectQuestionsFromAssignmentApi,
  collectRubricFromAssignmentApi,
  createClassAssignment,
  deleteAssignment,
  generateAssignmentAI,
  gradeSubmission,
  listAssignmentSubmissions,
  listClassAssignments,
  listClassStudents,
  listClassStudyGroups,
  listCommentTemplatesApi,
  parseExamToAssignmentApi,
  executeRegradeAssignment,
  previewRegradeAssignment,
  releaseAssignmentAnswers,
  releaseAssignmentGrades,
  remindMissingSubmissions,
  requestAIGradeSuggestion,
  returnSubmissionForRevision,
  setSubmissionGradeRelease,
  updateAssignment,
} from "../../lib/api";
import {
  defaultDueDateTimeInput,
  formatRemindMissingSummary,
  getDeadlinePresetValue,
  isoUtcToLocalDateTimeInput,
  localDateTimeInputToIsoUtc,
  matchStudyGroupsForLayer,
} from "../../lib/assignment-deadline";
import { CommentBankModal, type CommentBankPrefillDraft } from "./CommentBankModal";
import { QuestionBankPickerModal, type QuestionBankPrefillDraft } from "./QuestionBankPickerModal";
import { RubricLibraryModal } from "./RubricLibraryModal";
import { StudyGroupsDrawer } from "./StudyGroupsDrawer";
import { SubmissionVersionComparePanel } from "./SubmissionVersionComparePanel";
import {
  buildDefaultRubricLevels,
  calculateRubricTotalPoints,
  normalizeRubricItems,
} from "../../lib/rubricUtils";
import { formatLocalDate, formatLocalDateTime } from "../../lib/datetime";
import {
  getLocalizedErrorInfo,
  getLocalizedErrorMessage,
  OPEN_AI_SETTINGS_EVENT,
  type LocalizedErrorInfo,
} from "../../lib/errors";
import { restoreRecycleBinItem } from "../../lib/recycle-bin-api";
import { useTeacherDraftGuard } from "../../hooks/useTeacherDraftGuard";
import { DraftRecoveryBanner } from "./DraftRecoveryBanner";
import { toast } from "sonner";
import { evaluateSymbolicEquivalence } from "../../lib/symbolic-grader";
import { isAbortError } from "../../lib/useAsyncResource";
import { LazyMathFormulaInput } from "../stem/LazyMathFormulaInput";
import { TextbookChapterSelector } from "../textbooks/TextbookChapterSelector";
import type { TextbookPrepLaunchPayload } from "../textbooks/TextbookLibraryPanel";
import { useConfirm } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";
import { useSelectedClassId } from "./useSelectedClassId";

export function computeAdoptedTotalScore(
  sug: Pick<AIGradeSuggestion, "suggestedScore" | "rubricScores">,
): number {
  if (Array.isArray(sug.rubricScores) && sug.rubricScores.length > 0) {
    const sum = sug.rubricScores.reduce(
      (acc, rs) => acc + (Number.isFinite(rs.score) ? rs.score : 0),
      0,
    );
    return Math.round(sum * 10) / 10;
  }
  const score = Number.isFinite(sug.suggestedScore) ? sug.suggestedScore : 0;
  return Math.round(score * 10) / 10;
}

export function shouldAutoApplyBatchSuggestion(
  sug:
    | Pick<AIGradeSuggestion, "usedFallback"> &
        Partial<Pick<AIGradeSuggestion, "degraded" | "emptySubmissionGuard" | "model">>
    | null
    | undefined,
): boolean {
  if (!sug) return false;
  if (sug.usedFallback || sug.degraded || sug.emptySubmissionGuard) return false;
  if (sug.model === "deterministic-empty-guard") return false;
  return true;
}

const STEM_SNIPPETS = {
  mafs: "\n```mafs\n{\"title\":\"函数图像\",\"xDomain\":[-5,5],\"yDomain\":[-4,6],\"functions\":[{\"expr\":\"x^2 - 2*x\",\"color\":\"#4f46e5\",\"label\":\"f(x)=x²-2x\"}],\"points\":[{\"x\":1,\"y\":-1,\"label\":\"顶点(1,-1)\"}]}\n```\n",
  jsxgraph: "\n```jsxgraph\n{\"title\":\"几何作图\",\"boundingBox\":[-5,5,5,-5],\"points\":[{\"id\":\"A\",\"x\":-3,\"y\":-1,\"name\":\"A\"},{\"id\":\"B\",\"x\":3,\"y\":-1,\"name\":\"B\"},{\"id\":\"C\",\"x\":0,\"y\":3,\"name\":\"C\"}],\"segments\":[{\"from\":\"A\",\"to\":\"B\"},{\"from\":\"B\",\"to\":\"C\"},{\"from\":\"C\",\"to\":\"A\"}]}\n```\n",
  matter: "\n```matter\n{\"scene\":\"inclined-plane\",\"title\":\"斜面受力仿真\",\"angleDeg\":28,\"friction\":0.1,\"gravity\":1}\n```\n",
  chem: " $\\ce{2H2 + O2 -> 2H2O}$ ",
} as const;

interface AssignmentsGradingPanelProps {
  classes: SchoolClassSummary[];
  materials: StorageObjectSummary[];
  aiSettings: ClientAISettings;
  onSaveAISettings?: (next: ClientAISettings) => void;
  onOpenAIModal?: () => void;
  onRefreshDashboard: () => Promise<void>;
  selectedClassId?: string;
  onSelectClassId?: (classId: string) => void;
  initialAssignmentId?: string | null;
  initialStudentId?: string | null;
  onConsumeInitialTarget?: () => void;
  openCreateDrawerSignal?: number;
  launchContext?: TextbookPrepLaunchPayload | null;
  onConsumeLaunchContext?: () => void;
  lessonPlanDraft?: LessonPlanToAssignmentDraft | null;
  onConsumeLessonPlanDraft?: () => void;
  currentUserId?: string;
  schoolId?: string;
  currentUserRole?: string;
}

const DEFAULT_QUICK_COMMENTS_ZH = [
  "思路清晰，解题步骤完整！",
  "计算过程请再仔细核对。",
  "注意单位换算与答题规范。",
  "论证充分，继续保持！",
];

const DEFAULT_QUICK_COMMENTS_EN = [
  "Clear logic and complete steps!",
  "Please double-check your calculation.",
  "Pay attention to units and formatting.",
  "Well-argued response, keep it up!",
];

function getAssignmentCategoryLabel(cat: AssignmentCategory | undefined, zh: boolean): string {
  switch (cat) {
    case "quiz":
      return zh ? "小测" : "Quiz";
    case "midterm":
      return zh ? "期中" : "Midterm";
    case "final":
      return zh ? "期末" : "Final";
    case "participation":
      return zh ? "平时表现" : "Participation";
    default:
      return zh ? "日常作业" : "Homework";
  }
}

type SubmissionFilter = "all" | "pending" | "missing" | "returned" | "graded" | "late";

function getFileExtension(key: string): string {
  const base = key.split("/").pop() ?? key;
  const idx = base.lastIndexOf(".");
  return idx >= 0 ? base.slice(idx + 1).toLowerCase() : "";
}

function isImageKey(key: string): boolean {
  return ["png", "jpg", "jpeg", "webp", "gif"].includes(getFileExtension(key));
}

function isInlinePreviewableKey(key: string): boolean {
  return ["png", "jpg", "jpeg", "webp", "pdf", "txt", "md"].includes(getFileExtension(key));
}

function isUnsubmittedSubmission(sub: SubmissionItem): boolean {
  return sub.status === "pending" || sub.id.startsWith("pending_");
}

export function AssignmentsGradingPanel({
  classes,
  materials,
  aiSettings,
  onOpenAIModal,
  onRefreshDashboard,
  selectedClassId: controlledClassId,
  onSelectClassId,
  initialAssignmentId,
  initialStudentId,
  onConsumeInitialTarget,
  openCreateDrawerSignal,
  launchContext,
  onConsumeLaunchContext,
  lessonPlanDraft,
  onConsumeLessonPlanDraft,
  currentUserId,
  schoolId,
  currentUserRole,
}: AssignmentsGradingPanelProps) {
  const { locale, t, pick } = useI18n();
  const isSandbox = useIsSandbox();
  const confirm = useConfirm();
  const drawerTitleId = useId();
  const onConsumeInitialTargetRef = useRef(onConsumeInitialTarget);
  onConsumeInitialTargetRef.current = onConsumeInitialTarget;
  const initialTargetRef = useRef<{
    assignmentId?: string | null;
    studentId?: string | null;
  }>({
    assignmentId: initialAssignmentId,
    studentId: initialStudentId,
  });
  initialTargetRef.current = {
    assignmentId: initialAssignmentId,
    studentId: initialStudentId,
  };
  const lastConsumedInitialTargetRef = useRef<string | null>(null);

  const [selectedClassId, setSelectedClassId] = useSelectedClassId({
    classes,
    controlledClassId,
    onSelectClassId,
  });

  const [assignments, setAssignments] = useState<AssignmentItem[]>([]);
  const [workspaceView, setWorkspaceView] = useState<"list" | "grading">(() =>
    initialAssignmentId ? "grading" : "list",
  );
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadErrorInfo, setLoadErrorInfo] = useState<LocalizedErrorInfo | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionErrorInfo, setActionErrorInfo] = useState<LocalizedErrorInfo | null>(null);
  const [busyAssignmentId, setBusyAssignmentId] = useState<string | null>(null);

  // Slide-over Drawer for Create / Edit Assignment
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [assignmentType, setAssignmentType] = useState<AssignmentCategory>("homework");
  const [questionBankOpen, setQuestionBankOpen] = useState(false);
  const [questionBankPrefillDraft, setQuestionBankPrefillDraft] =
    useState<QuestionBankPrefillDraft | null>(null);
  const [questionBankRefreshKey, setQuestionBankRefreshKey] = useState(0);
  const [commentBankOpen, setCommentBankOpen] = useState(false);
  const [commentBankPrefillDraft, setCommentBankPrefillDraft] =
    useState<CommentBankPrefillDraft | null>(null);
  const [collectingToBank, setCollectingToBank] = useState(false);
  const [titleZh, setTitleZh] = useState("");
  const [titleEn, setTitleEn] = useState("");
  const [descriptionZh, setDescriptionZh] = useState("");
  const [descriptionEn, setDescriptionEn] = useState("");
  const [showBilingualFields, setShowBilingualFields] = useState(false);
  const autoFilledAiTopicRef = useRef("");
  const [dueDateTime, setDueDateTime] = useState(() => defaultDueDateTimeInput(3));
  const [publishAtInput, setPublishAtInput] = useState("");
  const [timeLimitMinutesInput, setTimeLimitMinutesInput] = useState<string>("");
  const [targetClassIds, setTargetClassIds] = useState<string[]>([]);
  const [classStudents, setClassStudents] = useState<ClassStudentSummary[]>([]);
  const [studyGroups, setStudyGroups] = useState<ClassStudyGroup[]>([]);
  const [studyGroupsDrawerOpen, setStudyGroupsDrawerOpen] = useState(false);
  const [targetMode, setTargetMode] = useState<"all" | "groups" | "students">("all");
  const [selectedTargetGroupIds, setSelectedTargetGroupIds] = useState<string[]>([]);
  const [selectedTargetStudentIds, setSelectedTargetStudentIds] = useState<string[]>([]);
  const [targetSelectionError, setTargetSelectionError] = useState<string | null>(null);
  const [lockedTargetStudent, setLockedTargetStudent] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [pendingLayerFilter, setPendingLayerFilter] = useState<
    "foundation" | "standard" | "challenge" | null
  >(null);
  const [layerAutoMatchBanner, setLayerAutoMatchBanner] = useState<string | null>(null);
  const [latePolicy, setLatePolicy] = useState<AssignmentLatePolicy>("allow");
  const [lateWindowMinutes, setLateWindowMinutes] = useState<number>(60);
  const [lateDeductPercent, setLateDeductPercent] = useState<number>(10);
  const [autoRemindBeforeMinutes, setAutoRemindBeforeMinutes] = useState<string>("");
  const [answerReleasePolicy, setAnswerReleasePolicy] = useState<AnswerReleasePolicy>("immediate");
  const [gradeReleasePolicy, setGradeReleasePolicy] = useState<GradeReleasePolicy>("immediate");
  const [releasingGrades, setReleasingGrades] = useState(false);
  const [togglingSubReleaseId, setTogglingSubReleaseId] = useState<string | null>(null);
  const [rubricLibraryOpen, setRubricLibraryOpen] = useState(false);
  const [collectingRubric, setCollectingRubric] = useState(false);
  const [multiSelectScoring, setMultiSelectScoring] = useState<MultiSelectScoringMode>("all_or_nothing");
  const [timeLimitGraceSeconds, setTimeLimitGraceSeconds] = useState<number>(30);
  const [shuffleQuestions, setShuffleQuestions] = useState<boolean>(false);
  const [shuffleOptions, setShuffleOptions] = useState<boolean>(false);
  const [releasingAnswers, setReleasingAnswers] = useState(false);
  const [regradePreview, setRegradePreview] = useState<RegradeSummaryResponse | null>(null);
  const [loadingRegradePreview, setLoadingRegradePreview] = useState(false);
  const [executingRegrade, setExecutingRegrade] = useState(false);
  const [maxScore, setMaxScore] = useState(100);
  const [attachmentKey, setAttachmentKey] = useState<string>("");
  const [questions, setQuestions] = useState<AssignmentQuestion[]>([]);
  const [rubric, setRubric] = useState<AssignmentRubricItem[]>([]);
  const [textbookId, setTextbookId] = useState<string | null>(null);
  const [chapterId, setChapterId] = useState<string | null>(null);
  const [knowledgePointsText, setKnowledgePointsText] = useState("");
  const [aiTopic, setAiTopic] = useState("");
  const [aiQuestionCount, setAiQuestionCount] = useState(3);
  const [generatingAI, setGeneratingAI] = useState(false);
  const [importingExam, setImportingExam] = useState(false);
  const [examPreview, setExamPreview] = useState<ParseExamResponse | null>(null);
  const examFileInputRef = useRef<HTMLInputElement | null>(null);
  const [aiGenDegradation, setAiGenDegradation] = useState<AIDegradationInfo | null>(null);
  const handleOpenGlobalAIModal = useCallback(() => {
    if (onOpenAIModal) {
      onOpenAIModal();
    } else if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(OPEN_AI_SETTINGS_EVENT, { detail: { tab: "school" } }),
      );
    }
  }, [onOpenAIModal]);
  const [savingAsg, setSavingAsg] = useState(false);
  const [asgNotice, setAsgNotice] = useState<string | null>(null);
  const [asgError, setAsgError] = useState<string | null>(null);
  const [asgErrorInfo, setAsgErrorInfo] = useState<LocalizedErrorInfo | null>(null);

  const assignmentDraftData = useMemo(
    () => ({
      assignmentType,
      titleZh,
      titleEn,
      descriptionZh,
      descriptionEn,
      dueDateTime,
      publishAtInput,
      timeLimitMinutesInput,
      maxScore,
      questions,
      rubric,
      knowledgePointsText,
      latePolicy,
      answerReleasePolicy,
      multiSelectScoring,
      shuffleQuestions,
      shuffleOptions,
    }),
    [
      assignmentType,
      titleZh,
      titleEn,
      descriptionZh,
      descriptionEn,
      dueDateTime,
      publishAtInput,
      timeLimitMinutesInput,
      maxScore,
      questions,
      rubric,
      knowledgePointsText,
      latePolicy,
      answerReleasePolicy,
      multiSelectScoring,
      shuffleQuestions,
      shuffleOptions,
    ],
  );
  const serializedAssignmentDraft = useMemo(
    () => JSON.stringify(assignmentDraftData),
    [assignmentDraftData],
  );
  const drawerBaselineRef = useRef<string>("");
  const drawerBaselineKeyRef = useRef<string>("");

  useEffect(() => {
    if (!drawerOpen) {
      drawerBaselineRef.current = "";
      drawerBaselineKeyRef.current = "";
      return;
    }
    const key = editingId ?? "new";
    if (drawerBaselineKeyRef.current !== key) {
      drawerBaselineKeyRef.current = key;
      drawerBaselineRef.current = serializedAssignmentDraft;
    }
  }, [drawerOpen, editingId, serializedAssignmentDraft]);

  const isAssignmentDrawerDirty = useMemo(() => {
    if (!drawerOpen) return false;
    if (!editingId) {
      return Boolean(
        titleZh.trim() ||
          titleEn.trim() ||
          descriptionZh.trim() ||
          descriptionEn.trim() ||
          questions.length > 0 ||
          rubric.length > 0,
      );
    }
    if (!drawerBaselineRef.current) return false;
    return serializedAssignmentDraft !== drawerBaselineRef.current;
  }, [
    drawerOpen,
    editingId,
    titleZh,
    titleEn,
    descriptionZh,
    descriptionEn,
    questions.length,
    rubric.length,
    serializedAssignmentDraft,
  ]);

  const assignmentDraftGuard = useTeacherDraftGuard({
    enabled: drawerOpen,
    userId: currentUserId ?? "",
    schoolId: schoolId ?? "default",
    entityType: "assignment",
    entityId: editingId ?? "new",
    data: assignmentDraftData,
    isDirty: isAssignmentDrawerDirty,
    onRestore: (draft) => {
      if (draft.assignmentType) setAssignmentType(draft.assignmentType);
      if (typeof draft.titleZh === "string") setTitleZh(draft.titleZh);
      if (typeof draft.titleEn === "string") setTitleEn(draft.titleEn);
      if (typeof draft.descriptionZh === "string") setDescriptionZh(draft.descriptionZh);
      if (typeof draft.descriptionEn === "string") setDescriptionEn(draft.descriptionEn);
      if (typeof draft.dueDateTime === "string") setDueDateTime(draft.dueDateTime);
      if (typeof draft.publishAtInput === "string") setPublishAtInput(draft.publishAtInput);
      if (typeof draft.timeLimitMinutesInput === "string") {
        setTimeLimitMinutesInput(draft.timeLimitMinutesInput);
      }
      if (typeof draft.maxScore === "number") setMaxScore(draft.maxScore);
      if (Array.isArray(draft.questions)) setQuestions(draft.questions);
      if (Array.isArray(draft.rubric)) setRubric(draft.rubric);
      if (typeof draft.knowledgePointsText === "string") {
        setKnowledgePointsText(draft.knowledgePointsText);
      }
      if (draft.latePolicy) setLatePolicy(draft.latePolicy);
      if (draft.answerReleasePolicy) setAnswerReleasePolicy(draft.answerReleasePolicy);
      if (draft.multiSelectScoring) setMultiSelectScoring(draft.multiSelectScoring);
      if (typeof draft.shuffleQuestions === "boolean") setShuffleQuestions(draft.shuffleQuestions);
      if (typeof draft.shuffleOptions === "boolean") setShuffleOptions(draft.shuffleOptions);
      toast.success(t.draftGuard.restoredToast);
    },
  });

  async function handleRequestCloseDrawer() {
    if (isAssignmentDrawerDirty) {
      assignmentDraftGuard.flushDraftNow();
      const ok = await confirm({
        title: t.draftGuard.unsavedConfirmTitle,
        description: t.draftGuard.unsavedConfirmDesc,
        confirmLabel: t.draftGuard.unsavedConfirmDiscardBtn,
        cancelLabel: t.confirm.cancel,
      });
      if (!ok) return;
    }
    setDrawerOpen(false);
  }
  const [activeFormulaTarget, setActiveFormulaTarget] = useState<{
    idx: number;
    field: "prompt" | "answerKey";
  } | null>(null);
  const [formulaDraft, setFormulaDraft] = useState("");
  const [previewQuestionIdx, setPreviewQuestionIdx] = useState<number | null>(null);
  const [symbolicMode, setSymbolicMode] = useState<"isEqual" | "isSame">("isEqual");
  const [symbolicResults, setSymbolicResults] = useState<
    Record<string, { equivalent: boolean; checking?: boolean; reason?: string; error?: string }>
  >({});

  // Submissions & Split-Pane Grading State
  const [activeAssignment, setActiveAssignment] = useState<AssignmentItem | null>(null);
  const [submissions, setSubmissions] = useState<SubmissionItem[]>([]);
  const [selectedSubId, setSelectedSubId] = useState<string | null>(null);

  const gradingAgentContext = useMemo(() => {
    const activeClass = classes.find((c) => c.id === selectedClassId);
    const activeSub = selectedSubId ? submissions.find((s) => s.id === selectedSubId) : undefined;
    const entities: AgentFocusedEntity[] = [];
    if (activeAssignment) {
      entities.push({
        type: "assignment",
        id: activeAssignment.id,
        label: pick(activeAssignment.titleZh, activeAssignment.titleEn),
        sublabel: activeAssignment.dueAt || undefined,
      });
    } else if (editingId) {
      const draftLabel = (titleZh || titleEn).trim() || editingId;
      entities.push({
        type: "assignment",
        id: editingId,
        label: draftLabel,
      });
    }
    if (activeSub) {
      entities.push({
        type: "student",
        id: activeSub.studentUserId,
        label: pick(activeSub.studentName, activeSub.studentNameEn),
        sublabel: activeSub.status,
      });
    }
    if (!selectedClassId && entities.length === 0) return null;
    return {
      classId: selectedClassId || undefined,
      className: activeClass ? pick(activeClass.className, activeClass.classNameEn) : undefined,
      studentId: activeSub?.studentUserId,
      studentName: activeSub ? pick(activeSub.studentName, activeSub.studentNameEn) : undefined,
      entities,
    };
  }, [classes, selectedClassId, activeAssignment, editingId, titleZh, titleEn, submissions, selectedSubId, pick]);
  const asgDraftConsumer = useWorkspaceDraftConsumer({
    sourceId: "teacher-assignments-grading",
    contextLayer: gradingAgentContext,
    targetTab: "grading",
    formKeys: ["assignment", "question_bank_collect", "comment_template"],
    isReady: classes.length > 0,
    captureSnapshot: () => ({
      drawerOpen,
      editingId,
      assignmentType,
      titleZh,
      titleEn,
      descriptionZh,
      descriptionEn,
      dueDateTime,
      publishAtInput,
      targetClassIds,
      maxScore,
      knowledgePointsText,
      questionBankOpen,
      questionBankPrefillDraft,
      commentBankOpen,
      commentBankPrefillDraft,
    }),
    restoreSnapshot: (snap) => {
      setDrawerOpen(snap.drawerOpen);
      setEditingId(snap.editingId);
      setAssignmentType(snap.assignmentType);
      setTitleZh(snap.titleZh);
      setTitleEn(snap.titleEn);
      setDescriptionZh(snap.descriptionZh);
      setDescriptionEn(snap.descriptionEn);
      setDueDateTime(snap.dueDateTime);
      setPublishAtInput(snap.publishAtInput);
      setTargetClassIds(snap.targetClassIds);
      setMaxScore(snap.maxScore);
      setKnowledgePointsText(snap.knowledgePointsText);
      setQuestionBankOpen(snap.questionBankOpen);
      setQuestionBankPrefillDraft(snap.questionBankPrefillDraft);
      setCommentBankOpen(snap.commentBankOpen);
      setCommentBankPrefillDraft(snap.commentBankPrefillDraft);
    },
    onApplyDraft: (values, meta) => {
      if (meta.formKey === "question_bank_collect") {
        const subjectCode =
          typeof values.subjectCode === "string" && values.subjectCode.trim()
            ? values.subjectCode.trim()
            : selectedClass?.subject;
        const difficulty =
          values.difficulty === "easy" ||
          values.difficulty === "medium" ||
          values.difficulty === "hard"
            ? values.difficulty
            : undefined;
        const knowledgePoints = Array.isArray(values.knowledgePoints)
          ? values.knowledgePoints.map(String).map((s) => s.trim()).filter(Boolean)
          : undefined;
        const stem =
          typeof values.questionText === "string" && values.questionText.trim()
            ? values.questionText.trim()
            : typeof values.stem === "string" && values.stem.trim()
              ? values.stem.trim()
              : undefined;
        const answerKey =
          typeof values.answerKey === "string" && values.answerKey.trim()
            ? values.answerKey.trim()
            : undefined;
        const assignmentId =
          typeof values.assignmentId === "string" && values.assignmentId.trim()
            ? values.assignmentId.trim()
            : undefined;
        setQuestionBankPrefillDraft({
          draftId: meta.draftId,
          subjectCode,
          difficulty,
          knowledgePoints,
          stem,
          answerKey,
          assignmentId,
        });
        setQuestionBankOpen(true);
        return true;
      }
      if (meta.formKey === "comment_template") {
        const category =
          typeof values.category === "string" && values.category.trim()
            ? values.category.trim()
            : "general";
        const content =
          typeof values.content === "string" ? values.content : "";
        const isPinned =
          typeof values.isPinned === "boolean" ? values.isPinned : false;
        setCommentBankPrefillDraft({
          draftId: meta.draftId,
          category,
          content,
          isPinned,
        });
        setCommentBankOpen(true);
        return true;
      }
      if (typeof values.classId === "string" && values.classId.trim()) {
        setSelectedClassId(values.classId.trim());
      }
      setEditingId(null);
      setDrawerOpen(true);
      if (typeof values.titleZh === "string" && values.titleZh.trim()) {
        setTitleZh(values.titleZh.trim());
      } else if (typeof values.title === "string" && values.title.trim()) {
        setTitleZh(values.title.trim());
      }
      if (typeof values.titleEn === "string" && values.titleEn.trim()) {
        setTitleEn(values.titleEn.trim());
        setShowBilingualFields(true);
      }
      if (typeof values.descriptionZh === "string" && values.descriptionZh.trim()) {
        setDescriptionZh(values.descriptionZh.trim());
      } else if (typeof values.description === "string" && values.description.trim()) {
        setDescriptionZh(values.description.trim());
      }
      if (typeof values.descriptionEn === "string" && values.descriptionEn.trim()) {
        setDescriptionEn(values.descriptionEn.trim());
        setShowBilingualFields(true);
      }
      if (typeof values.dueAt === "string" && values.dueAt.trim()) {
        setDueDateTime(
          isoUtcToLocalDateTimeInput(values.dueAt.trim()) || defaultDueDateTimeInput(3),
        );
      }
      if (typeof values.publishAt === "string" && values.publishAt.trim()) {
        setPublishAtInput(
          isoUtcToLocalDateTimeInput(values.publishAt.trim()) || values.publishAt.trim().slice(0, 16),
        );
      }
      if (
        values.assignmentType === "homework" ||
        values.assignmentType === "quiz" ||
        values.assignmentType === "midterm" ||
        values.assignmentType === "final" ||
        values.assignmentType === "participation"
      ) {
        setAssignmentType(values.assignmentType);
      }
      if (typeof values.maxScore === "number" && Number.isFinite(values.maxScore)) {
        setMaxScore(values.maxScore);
      }
      if (Array.isArray(values.targetClassIds)) {
        setTargetClassIds(values.targetClassIds.map(String));
      }
      if (Array.isArray(values.knowledgePoints)) {
        setKnowledgePointsText(values.knowledgePoints.map(String).join(", "));
      }
      return true;
    },
    onOtherWorkspaceAction: (action) => {
      if (action.type === "focusEntity") {
        if (action.entity?.type === "assignment" && action.entity.id) {
          const found = assignments.find((a) => a.id === action.entity?.id);
          if (found) {
            setActiveAssignment(found);
            return true;
          }
        }
        if (action.entity?.type === "student" && action.entity.id) {
          const sub = submissions.find((s) => s.studentUserId === action.entity?.id);
          if (sub) {
            setSelectedSubId(sub.id);
            return true;
          }
        }
      }
      return false;
    },
  });
  const [subFilter, setSubFilter] = useState<SubmissionFilter>("all");
  const [subSearch, setSubSearch] = useState("");
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [aiGradingSubId, setAiGradingSubId] = useState<string | null>(null);
  const [savingGradeSubId, setSavingGradeSubId] = useState<string | null>(null);
  const [draftScores, setDraftScores] = useState<Record<string, string>>({});
  const [draftFeedbacks, setDraftFeedbacks] = useState<Record<string, string>>({});
  const [draftRubricScores, setDraftRubricScores] = useState<
    Record<string, Record<string, string>>
  >({});
  const [draftQuestionScores, setDraftQuestionScores] = useState<
    Record<
      string,
      Record<string, { score: string; comment: string; autoGraded?: boolean; isCorrect?: boolean | null }>
    >
  >({});
  const [gradingMode, setGradingMode] = useState<"student" | "question">("student");
  const [selectedQuestionId, setSelectedQuestionId] = useState<string | null>(null);
  const [savingPerQuestion, setSavingPerQuestion] = useState(false);
  const [commentTemplates, setCommentTemplates] = useState<TeacherCommentTemplate[]>([]);
  const [aiSuggestions, setAiSuggestions] = useState<Record<string, AIGradeSuggestion>>({});
  const [gradeNotice, setGradeNotice] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  // Loop 7: Clone Modal, Return for Revision Modal, Remind Missing
  const [cloneSourceAsg, setCloneSourceAsg] = useState<AssignmentItem | null>(null);
  const [cloneClassIds, setCloneClassIds] = useState<string[]>([]);
  const [cloningAsg, setCloningAsg] = useState(false);
  const [returnTargetSub, setReturnTargetSub] = useState<SubmissionItem | null>(null);
  const [returnReasonInput, setReturnReasonInput] = useState("");
  const [returningSub, setReturningSub] = useState(false);
  const [remindingMissing, setRemindingMissing] = useState(false);

  // Batch AI Pre-Grade & Batch Confirm State
  const [batchAiProgress, setBatchAiProgress] = useState<{ done: number; total: number } | null>(
    null,
  );
  const [batchConfirming, setBatchConfirming] = useState(false);
  const [batchConfirmProgress, setBatchConfirmProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [batchConfirmFailures, setBatchConfirmFailures] = useState<
    Array<{ subId: string; studentName: string; reason: string }>
  >([]);
  const batchCancelRef = useRef(false);
  const prevCreateSignalRef = useRef(openCreateDrawerSignal ?? 0);

  const activeTitle = locale === "en" ? titleEn : titleZh;
  const activeDescription = locale === "en" ? descriptionEn : descriptionZh;
  const hasAnyTitle = Boolean(titleZh.trim() || titleEn.trim());

  const selectedClass = classes.find((c) => c.id === selectedClassId);

  const resetForm = useCallback(() => {
    setEditingId(null);
    setAssignmentType("homework");
    setTitleZh("");
    setTitleEn("");
    setDescriptionZh("");
    setDescriptionEn("");
    setShowBilingualFields(false);
    autoFilledAiTopicRef.current = "";
    setDueDateTime(defaultDueDateTimeInput(3));
    setPublishAtInput("");
    setTimeLimitMinutesInput("");
    setTargetClassIds([]);
    setTargetMode("all");
    setSelectedTargetGroupIds([]);
    setSelectedTargetStudentIds([]);
    setTargetSelectionError(null);
    setLockedTargetStudent(null);
    setPendingLayerFilter(null);
    setLayerAutoMatchBanner(null);
    setLatePolicy("allow");
    setLateWindowMinutes(60);
    setLateDeductPercent(10);
    setAutoRemindBeforeMinutes("");
    setAnswerReleasePolicy("immediate");
    setMultiSelectScoring("all_or_nothing");
    setTimeLimitGraceSeconds(30);
    setShuffleQuestions(false);
    setShuffleOptions(false);
    setMaxScore(100);
    setAttachmentKey("");
    setQuestions([]);
    setRubric([]);
    setTextbookId(null);
    setChapterId(null);
    setKnowledgePointsText("");
    setAiTopic("");
    setAiQuestionCount(3);
    setAsgError(null);
    setAsgNotice(null);
  }, []);

  useEffect(() => {
    if (!launchContext) return;
    const { textbook, chapter, classId: ctxClassId } = launchContext;
    if (ctxClassId && classes.some((c) => c.id === ctxClassId)) {
      setSelectedClassId(ctxClassId);
    }
    resetForm();
    setTextbookId(textbook.id);
    setChapterId(chapter.id);
    const chTitleZh = chapter.code ? `${chapter.code} ${chapter.titleZh}` : chapter.titleZh;
    const chTitleEn = chapter.code ? `${chapter.code} ${chapter.titleEn}` : chapter.titleEn;
    const topicStr = locale === "en" ? chTitleEn : chTitleZh;
    setAiTopic(topicStr);
    autoFilledAiTopicRef.current = topicStr;
    setTitleZh(chTitleZh);
    setTitleEn(chTitleEn);
    if (chapter.keyPoints.length > 0) {
      setKnowledgePointsText(chapter.keyPoints.join(", "));
    }
    setDrawerOpen(true);
    onConsumeLaunchContext?.();
  }, [classes, launchContext, locale, onConsumeLaunchContext, onSelectClassId, resetForm]);

  // Wave 1: Load personal cloud comment templates on mount
  useEffect(() => {
    const controller = new AbortController();
    listCommentTemplatesApi(controller.signal)
      .then((res) => setCommentTemplates(res.templates || []))
      .catch(() => {
        // Non-blocking: falls back to built-in quick comments
      });
    return () => controller.abort();
  }, []);

  // Wave 1: Consume lesson-plan-to-assignment / remediation draft with unsaved-draft guard
  useEffect(() => {
    if (!lessonPlanDraft) return;
    let cancelled = false;
    const applyDraft = async () => {
      if (drawerOpen && (titleZh.trim() || titleEn.trim() || questions.length > 0)) {
        const ok = await confirm({
          title: locale === "zh-CN" ? "覆盖当前未保存作业草稿？" : "Replace current assignment draft?",
          description:
            locale === "zh-CN"
              ? "您正在编辑一份作业草稿，导入新内容将覆盖当前未保存的编辑。"
              : "You have an open assignment draft. Importing will replace it.",
          confirmLabel: locale === "zh-CN" ? "覆盖并导入" : "Replace & Import",
          variant: "danger",
        });
        if (!ok || cancelled) {
          onConsumeLessonPlanDraft?.();
          return;
        }
      }
      resetForm();
      if (
        lessonPlanDraft.targetClassId &&
        classes.some((c) => c.id === lessonPlanDraft.targetClassId)
      ) {
        setSelectedClassId(lessonPlanDraft.targetClassId);
      }
      setTitleZh(lessonPlanDraft.titleZh);
      setTitleEn(lessonPlanDraft.titleEn || lessonPlanDraft.titleZh);
      setDescriptionZh(lessonPlanDraft.descriptionZh || "");
      setTextbookId(lessonPlanDraft.textbookId ?? null);
      setChapterId(lessonPlanDraft.chapterId ?? null);
      if (lessonPlanDraft.knowledgePoints?.length) {
        setKnowledgePointsText(lessonPlanDraft.knowledgePoints.join(", "));
      }
      if (lessonPlanDraft.questions.length > 0) {
        setQuestions(lessonPlanDraft.questions);
        const totalPts = lessonPlanDraft.questions.reduce((s, q) => s + (q.points || 0), 0);
        if (totalPts > 0) setMaxScore(totalPts);
      }
      if (lessonPlanDraft.targetStudentIds && lessonPlanDraft.targetStudentIds.length > 0) {
        setTargetMode("students");
        setSelectedTargetStudentIds([...lessonPlanDraft.targetStudentIds]);
        setLockedTargetStudent(lessonPlanDraft.lockedTargetStudent ?? null);
      } else if (lessonPlanDraft.layerFilter && lessonPlanDraft.layerFilter !== "all") {
        const matched = matchStudyGroupsForLayer(studyGroups, lessonPlanDraft.layerFilter);
        if (matched.length > 0) {
          setTargetMode("groups");
          setSelectedTargetGroupIds(matched);
          const tierLabel =
            lessonPlanDraft.layerFilter === "foundation"
              ? t.assignmentPolicy.tierFoundation
              : lessonPlanDraft.layerFilter === "standard"
                ? t.assignmentPolicy.tierStandard
                : t.assignmentPolicy.tierChallenge;
          setLayerAutoMatchBanner(
            t.assignmentPolicy.targetingLayerAutoMatched
              .replace("{tier}", tierLabel)
              .replace("{count}", String(matched.length)),
          );
        } else {
          setPendingLayerFilter(lessonPlanDraft.layerFilter);
        }
      }
      setDrawerOpen(true);
      onConsumeLessonPlanDraft?.();
    };
    void applyDraft();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lessonPlanDraft]);

  useEffect(() => {
    if (
      openCreateDrawerSignal !== undefined &&
      openCreateDrawerSignal > prevCreateSignalRef.current
    ) {
      prevCreateSignalRef.current = openCreateDrawerSignal;
      resetForm();
      setDrawerOpen(true);
    }
  }, [openCreateDrawerSignal, resetForm]);

  const handleInspectSubmissions = useCallback(
    async (asg: AssignmentItem, focusStudentId?: string | null) => {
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
        const nextRubric: Record<string, Record<string, string>> = {};
        const nextQScores: Record<
          string,
          Record<string, { score: string; comment: string; autoGraded?: boolean; isCorrect?: boolean | null }>
        > = {};
        const nextAi: Record<string, AIGradeSuggestion> = {};
        for (const sub of res.submissions) {
          nextScores[sub.id] = sub.score !== null ? String(sub.score) : "";
          nextFeedbacks[sub.id] = sub.feedback ?? "";
          if (sub.rubricScores && sub.rubricScores.length > 0) {
            const map: Record<string, string> = {};
            for (const rs of sub.rubricScores) {
              map[rs.criterion] = String(rs.score);
            }
            nextRubric[sub.id] = map;
          }
          if (sub.questionScores && sub.questionScores.length > 0) {
            const qMap: Record<
              string,
              { score: string; comment: string; autoGraded?: boolean; isCorrect?: boolean | null }
            > = {};
            for (const qs of sub.questionScores) {
              qMap[qs.questionId] = {
                score: String(qs.score),
                comment: qs.comment ?? "",
                autoGraded: qs.autoGraded,
                isCorrect: qs.isCorrect,
              };
            }
            nextQScores[sub.id] = qMap;
          } else if (sub.autoObjectiveSummary?.items?.length) {
            const qMap: Record<
              string,
              { score: string; comment: string; autoGraded?: boolean; isCorrect?: boolean | null }
            > = {};
            for (const item of sub.autoObjectiveSummary.items) {
              qMap[item.questionId] = {
                score: String(item.earnedPoints),
                comment: "",
                autoGraded: true,
                isCorrect: item.isCorrect,
              };
            }
            nextQScores[sub.id] = qMap;
          }
          if (sub.aiFeedback) {
            nextAi[sub.id] = sub.aiFeedback;
          }
        }
        setDraftScores(nextScores);
        setDraftFeedbacks(nextFeedbacks);
        setDraftRubricScores(nextRubric);
        setDraftQuestionScores(nextQScores);
        setAiSuggestions(nextAi);
        setSelectedQuestionId(res.assignment.questions?.[0]?.id ?? null);

        if (focusStudentId) {
          const target = res.submissions.find((s) => s.studentUserId === focusStudentId);
          setSelectedSubId(target?.id ?? res.submissions[0]?.id ?? null);
        } else {
          const firstSubmitted = res.submissions.find(
            (s) => s.status === "submitted" || s.status === "late",
          );
          setSelectedSubId(firstSubmitted?.id ?? res.submissions[0]?.id ?? null);
        }
      } catch (err) {
        setActionError(getLocalizedErrorMessage(err, t));
      } finally {
        setLoadingSubs(false);
      }
    },
    [t],
  );

  const loadAssignments = useCallback(
    async (clsId: string, signal?: AbortSignal) => {
      if (!clsId) {
        setAssignments([]);
        setLoadError(null);
        setLoadErrorInfo(null);
        return;
      }
      setLoading(true);
      setLoadError(null);
      setLoadErrorInfo(null);
      try {
        const res = await listClassAssignments(clsId, signal);
        if (signal?.aborted) return;
        setAssignments(res.assignments);
        // Auto-select initial target or first published assignment
        const pendingAssignmentId = initialTargetRef.current.assignmentId;
        const pendingStudentId = initialTargetRef.current.studentId;
        if (pendingAssignmentId) {
          const target = res.assignments.find((a) => a.id === pendingAssignmentId);
          if (target) {
            lastConsumedInitialTargetRef.current = `${pendingAssignmentId}::${pendingStudentId ?? ""}`;
            void handleInspectSubmissions(target, pendingStudentId);
            onConsumeInitialTargetRef.current?.();
            return;
          }
        }
        if (res.assignments.length > 0) {
          const preferred =
            res.assignments.find((a) => a.status === "published") ?? res.assignments[0];
          void handleInspectSubmissions(preferred);
        } else {
          setActiveAssignment(null);
          setSubmissions([]);
          setSelectedSubId(null);
        }
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        const info = getLocalizedErrorInfo(err, t, t.common.loadFailed);
        setLoadError(info.message);
        setLoadErrorInfo(info);
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [handleInspectSubmissions, t],
  );

  useEffect(() => {
    if (!initialAssignmentId) {
      lastConsumedInitialTargetRef.current = null;
      return;
    }
    if (assignments.length === 0) return;
    const targetKey = `${initialAssignmentId}::${initialStudentId ?? ""}`;
    if (lastConsumedInitialTargetRef.current === targetKey) return;
    const target = assignments.find((a) => a.id === initialAssignmentId);
    if (!target) return;
    lastConsumedInitialTargetRef.current = targetKey;
    void handleInspectSubmissions(target, initialStudentId);
    onConsumeInitialTargetRef.current?.();
  }, [assignments, handleInspectSubmissions, initialAssignmentId, initialStudentId]);

  useEffect(() => {
    if (!selectedClassId) {
      setClassStudents([]);
      setStudyGroups([]);
      return;
    }
    const controller = new AbortController();
    void loadAssignments(selectedClassId, controller.signal);
    Promise.all([
      listClassStudents(selectedClassId, controller.signal).catch(() => ({ students: [] })),
      listClassStudyGroups(selectedClassId, controller.signal).catch(() => ({ studyGroups: [] })),
    ]).then(([stuRes, grpRes]) => {
      if (controller.signal.aborted) return;
      setClassStudents(stuRes.students || []);
      setStudyGroups(grpRes.studyGroups || []);
    });
    setActionError(null);
    return () => controller.abort();
  }, [selectedClassId, loadAssignments]);

  useAgentWorkspaceRefresh(
    ["assignments", "comment_templates", "question_bank"],
    (detail) => {
      if (detail.domains.includes("assignments") && selectedClassId) {
        void loadAssignments(selectedClassId);
      }
      if (detail.domains.includes("comment_templates")) {
        void listCommentTemplatesApi()
          .then((res) => setCommentTemplates(res.templates || []))
          .catch(() => {
            // Non-blocking refresh
          });
      }
      if (detail.domains.includes("question_bank")) {
        setQuestionBankRefreshKey((k) => k + 1);
      }
    },
  );

  useEffect(() => {
    if (!pendingLayerFilter || studyGroups.length === 0) return;
    const matched = matchStudyGroupsForLayer(studyGroups, pendingLayerFilter);
    if (matched.length > 0) {
      setTargetMode("groups");
      setSelectedTargetGroupIds(matched);
      const tierLabel =
        pendingLayerFilter === "foundation"
          ? t.assignmentPolicy.tierFoundation
          : pendingLayerFilter === "standard"
            ? t.assignmentPolicy.tierStandard
            : t.assignmentPolicy.tierChallenge;
      setLayerAutoMatchBanner(
        t.assignmentPolicy.targetingLayerAutoMatched
          .replace("{tier}", tierLabel)
          .replace("{count}", String(matched.length)),
      );
    }
    setPendingLayerFilter(null);
  }, [pendingLayerFilter, studyGroups, t.assignmentPolicy]);

  function startEditAssignment(asg: AssignmentItem) {
    setEditingId(asg.id);
    setAssignmentType(asg.assignmentType ?? "homework");
    setTitleZh(asg.titleZh ?? "");
    setTitleEn(asg.titleEn ?? "");
    setDescriptionZh(asg.descriptionZh ?? "");
    setDescriptionEn(asg.descriptionEn ?? "");
    setShowBilingualFields(false);
    autoFilledAiTopicRef.current = "";
    setDueDateTime(isoUtcToLocalDateTimeInput(asg.dueAt) || defaultDueDateTimeInput(3));
    setPublishAtInput(isoUtcToLocalDateTimeInput(asg.publishAt));
    setTargetClassIds([]);
    const grpIds = asg.targetGroupIds ?? [];
    const stuIds = asg.targetStudentIds ?? [];
    if (grpIds.length > 0) {
      setTargetMode("groups");
      setSelectedTargetGroupIds(grpIds);
      setSelectedTargetStudentIds([]);
    } else if (stuIds.length > 0) {
      setTargetMode("students");
      setSelectedTargetGroupIds([]);
      setSelectedTargetStudentIds(stuIds);
    } else {
      setTargetMode("all");
      setSelectedTargetGroupIds([]);
      setSelectedTargetStudentIds([]);
    }
    setLockedTargetStudent(null);
    setPendingLayerFilter(null);
    setLayerAutoMatchBanner(null);
    setLatePolicy(asg.latePolicy ?? "allow");
    setLateWindowMinutes(asg.lateWindowMinutes && asg.lateWindowMinutes > 0 ? asg.lateWindowMinutes : 60);
    setLateDeductPercent(asg.lateDeductPercent && asg.lateDeductPercent > 0 ? asg.lateDeductPercent : 10);
    setAutoRemindBeforeMinutes(
      asg.autoRemindBeforeMinutes && asg.autoRemindBeforeMinutes > 0
        ? String(asg.autoRemindBeforeMinutes)
        : "",
    );
    setAnswerReleasePolicy(asg.answerReleasePolicy ?? "immediate");
    setGradeReleasePolicy(asg.gradeReleasePolicy ?? "immediate");
    setMultiSelectScoring(asg.multiSelectScoring ?? "all_or_nothing");
    setTimeLimitGraceSeconds(
      typeof asg.timeLimitGraceSeconds === "number" ? asg.timeLimitGraceSeconds : 30,
    );
    setShuffleQuestions(Boolean(asg.shuffleQuestions));
    setShuffleOptions(Boolean(asg.shuffleOptions));
    setMaxScore(asg.maxScore);
    setAttachmentKey(asg.attachmentKey ?? "");
    setQuestions(asg.questions ?? []);
    setRubric(asg.rubric ?? []);
    setTimeLimitMinutesInput(
      asg.timeLimitMinutes && asg.timeLimitMinutes > 0 ? String(asg.timeLimitMinutes) : "",
    );
    setTextbookId(asg.textbookId ?? null);
    setChapterId(asg.chapterId ?? null);
    setKnowledgePointsText((asg.knowledgePoints ?? []).join(", "));
    setAsgNotice(null);
    setAsgError(null);
    setDrawerOpen(true);
  }

  async function handleGenerateQuestionsAI() {
    const topicText = aiTopic.trim() || activeTitle.trim() || titleZh.trim() || titleEn.trim();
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
        questionCount: Math.max(1, Math.min(10, aiQuestionCount)),
        maxScore,
        attachmentKeys: attachmentKey ? [attachmentKey] : undefined,
      });
      setTitleZh(res.titleZh || res.titleEn);
      setTitleEn(res.titleEn || res.titleZh);
      setDescriptionZh(res.descriptionZh || res.descriptionEn);
      setDescriptionEn(res.descriptionEn || res.descriptionZh);
      setQuestions(res.questions);
      setRubric(res.rubric);
      setAiGenDegradation(extractAIDegradation(res));
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, t.ai.errorMessage);
      setAsgError(info.message);
      setAsgErrorInfo(info);
    } finally {
      setGeneratingAI(false);
    }
  }

  async function handleExamFileSelected(file: File | null) {
    if (!file) return;
    setImportingExam(true);
    setAsgError(null);
    setAsgErrorInfo(null);
    try {
      const providerCfg = getActiveProviderRequestConfig(aiSettings);
      const res = await parseExamToAssignmentApi({
        file,
        subject: selectedClass?.subject || t.common.defaultSubjectMath,
        gradeLevel: selectedClass?.gradeLevel ?? 8,
        stage: selectedClass?.stage,
        locale,
        maxScore,
        provider: providerCfg.provider,
        model: providerCfg.model,
        apiKey: providerCfg.apiKey,
        baseUrl: providerCfg.baseUrl,
      });
      setExamPreview(res);
      setAiGenDegradation(extractAIDegradation(res));
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, t.ai.errorMessage);
      setAsgError(info.message);
      setAsgErrorInfo(info);
    } finally {
      setImportingExam(false);
      if (examFileInputRef.current) {
        examFileInputRef.current.value = "";
      }
    }
  }

  function handleApplyExamPreview() {
    if (!examPreview) return;
    setTitleZh(examPreview.titleZh || examPreview.titleEn);
    setTitleEn(examPreview.titleEn || examPreview.titleZh);
    setDescriptionZh(examPreview.descriptionZh || examPreview.descriptionEn);
    setDescriptionEn(examPreview.descriptionEn || examPreview.descriptionZh);
    setQuestions(examPreview.questions);
    if (examPreview.rubric.length > 0) {
      setRubric(examPreview.rubric);
    }
    if (examPreview.maxScore > 0) {
      setMaxScore(examPreview.maxScore);
    }
    setExamPreview(null);
  }

  async function handleSaveAssignment(
    e: SubmitEvent<HTMLFormElement> | null,
    targetStatus: "draft" | "published" | "closed",
  ) {
    if (e) e.preventDefault();
    if (!selectedClassId || !hasAnyTitle) return;
    if (targetMode === "groups" && selectedTargetGroupIds.length === 0) {
      const msg =
        locale === "en"
          ? "Please select at least one study group, or switch to Whole Class before saving."
          : "请至少选择一个分层学习小组，或切换为「全班学生」后再提交。";
      setTargetSelectionError(msg);
      setAsgError(msg);
      return;
    }
    if (targetMode === "students" && selectedTargetStudentIds.length === 0) {
      const msg =
        locale === "en"
          ? "Please select at least one target student, or switch to Whole Class before saving."
          : "请至少选择一名目标学生，或切换为「全班学生」后再提交。";
      setTargetSelectionError(msg);
      setAsgError(msg);
      return;
    }
    setTargetSelectionError(null);
    setSavingAsg(true);
    setAsgError(null);
    setAsgNotice(null);
    try {
      const trimmedZh = titleZh.trim();
      const trimmedEn = titleEn.trim();
      const trimmedDescZh = descriptionZh.trim();
      const trimmedDescEn = descriptionEn.trim();
      const parsedKnowledgePoints = knowledgePointsText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const publishAtIso = publishAtInput.trim()
        ? localDateTimeInputToIsoUtc(publishAtInput)
        : null;
      const dueAtIso = localDateTimeInputToIsoUtc(dueDateTime);
      const parsedTimeLimit =
        timeLimitMinutesInput.trim() && Number(timeLimitMinutesInput) > 0
          ? Math.round(Number(timeLimitMinutesInput))
          : null;
      const parsedAutoRemind =
        autoRemindBeforeMinutes.trim() && Number(autoRemindBeforeMinutes) > 0
          ? Math.round(Number(autoRemindBeforeMinutes))
          : null;
      const resolvedTargetGroupIds = targetMode === "groups" ? selectedTargetGroupIds : [];
      const resolvedTargetStudentIds = targetMode === "students" ? selectedTargetStudentIds : [];
      const commonPayload = {
        assignmentType,
        dueAt: dueAtIso,
        publishAt: publishAtIso,
        timeLimitMinutes: parsedTimeLimit,
        maxScore,
        status: targetStatus,
        attachmentKey: attachmentKey || null,
        textbookId: textbookId || null,
        chapterId: chapterId || null,
        knowledgePoints: parsedKnowledgePoints,
        questions,
        rubric,
        targetScope: targetMode,
        targetGroupIds: resolvedTargetGroupIds,
        targetStudentIds: resolvedTargetStudentIds,
        latePolicy,
        lateWindowMinutes: latePolicy === "window" ? Math.max(1, Math.round(lateWindowMinutes)) : 0,
        lateDeductPercent:
          latePolicy === "deduct" ? Math.max(1, Math.min(100, Math.round(lateDeductPercent))) : 0,
        autoRemindBeforeMinutes: parsedAutoRemind,
        answerReleasePolicy,
        gradeReleasePolicy,
        multiSelectScoring,
        timeLimitGraceSeconds: Math.max(0, Math.min(600, Math.round(timeLimitGraceSeconds))),
        shuffleQuestions,
        shuffleOptions,
      };
      if (editingId) {
        const updatePayload = {
          ...commonPayload,
          ...(showBilingualFields || locale === "zh-CN"
            ? { titleZh: trimmedZh, descriptionZh: trimmedDescZh }
            : {}),
          ...(showBilingualFields || locale === "en"
            ? { titleEn: trimmedEn, descriptionEn: trimmedDescEn }
            : {}),
        };
        await updateAssignment(editingId, updatePayload);
      } else {
        const extraClassIds =
          targetMode === "all" ? targetClassIds.filter((cid) => cid !== selectedClassId) : [];
        await createClassAssignment(selectedClassId, {
          ...commonPayload,
          titleZh: trimmedZh || undefined,
          titleEn: trimmedEn || undefined,
          descriptionZh: trimmedDescZh || undefined,
          descriptionEn: trimmedDescEn || undefined,
          ...(extraClassIds.length > 0
            ? { targetClassIds: [selectedClassId, ...extraClassIds] }
            : {}),
        });
      }
      assignmentDraftGuard.clearDraft();
      setAsgNotice(t.teacher.asgSavedSuccess);
      resetForm();
      setDrawerOpen(false);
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

  async function handlePublishNow(asg: AssignmentItem) {
    setBusyAssignmentId(asg.id);
    setActionError(null);
    setGradeNotice(null);
    try {
      await updateAssignment(asg.id, { status: "published", publishAt: null });
      setGradeNotice(t.loop7.publishNowSuccess);
      await loadAssignments(selectedClassId);
      await onRefreshDashboard();
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setBusyAssignmentId(null);
    }
  }

  async function handleCloneSubmit() {
    if (!cloneSourceAsg || cloneClassIds.length === 0) return;
    setCloningAsg(true);
    setActionError(null);
    setGradeNotice(null);
    try {
      const res = await cloneAssignment(cloneSourceAsg.id, { targetClassIds: cloneClassIds });
      setGradeNotice(t.loop7.cloneSuccess.replace("{count}", String(res.assignments.length)));
      setCloneSourceAsg(null);
      setCloneClassIds([]);
      await loadAssignments(selectedClassId);
      await onRefreshDashboard();
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setCloningAsg(false);
    }
  }

  async function handleRemindMissing() {
    if (!activeAssignment || remindingMissing) return;
    setRemindingMissing(true);
    setActionError(null);
    setGradeNotice(null);
    try {
      const res = await remindMissingSubmissions(activeAssignment.id);
      setGradeNotice(
        formatRemindMissingSummary(res, {
          none: t.loop7.remindMissingNone,
          dualSuccess: t.assignmentPolicy.remindMissingDualSuccess,
        }),
      );
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setRemindingMissing(false);
    }
  }

  async function handleReleaseAnswers() {
    if (!activeAssignment || releasingAnswers) return;
    setReleasingAnswers(true);
    setActionError(null);
    setGradeNotice(null);
    try {
      const res = await releaseAssignmentAnswers(activeAssignment.id);
      setAssignments((prev) =>
        prev.map((a) => (a.id === activeAssignment.id ? { ...a, ...res.assignment } : a)),
      );
      setGradeNotice(
        locale === "en"
          ? "Standard answers have been released to students."
          : "已向全班学生公布标准答案与逐题解析。",
      );
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setReleasingAnswers(false);
    }
  }

  async function handleReleaseGrades() {
    if (!activeAssignment || releasingGrades) return;
    const draftCount = submissions.filter(
      (s) => s.status === "graded" && s.gradeReleaseStatus === "draft",
    ).length;
    const ok = await confirm({
      title: "确认统一发布成绩",
      description:
        draftCount > 0
          ? `即将向全班公开 ${draftCount} 份已批改草稿成绩，并触发学生/家长通知、知识掌握度写回与错题自动入库。发布后学生和家长将立即可见，是否继续？`
          : "当前没有待发布的草稿成绩，是否仍确认标记本作业成绩已统一发布？",
      confirmLabel: "确认统一放分",
      variant: "primary",
    });
    if (!ok) return;

    setReleasingGrades(true);
    setActionError(null);
    setGradeNotice(null);
    try {
      const res = await releaseAssignmentGrades(activeAssignment.id);
      setAssignments((prev) =>
        prev.map((a) =>
          a.id === activeAssignment.id
            ? {
                ...a,
                gradesReleasedAt: res.gradesReleasedAt ?? new Date().toISOString(),
                draftGradedCount: 0,
                releasedGradedCount: res.totalGradedCount,
              }
            : a,
        ),
      );
      setSubmissions((prev) =>
        prev.map((s) =>
          s.status === "graded" && s.gradeReleaseStatus === "draft"
            ? {
                ...s,
                gradeReleaseStatus: "released",
                gradeReleasedAt: res.gradesReleasedAt ?? new Date().toISOString(),
              }
            : s,
        ),
      );
      const msg =
        res.releasedCount > 0
          ? `已统一发布 ${res.releasedCount} 份成绩，并同步推送通知与学情更新。`
          : "全部已批改成绩此前均已发布（幂等完成，无重复通知）。";
      setGradeNotice(msg);
      toast.success(msg);
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setReleasingGrades(false);
    }
  }

  async function handleToggleSubmissionRelease(sub: SubmissionItem) {
    if (togglingSubReleaseId) return;
    const nextStatus: GradeReleaseStatus =
      sub.gradeReleaseStatus === "draft" ? "released" : "draft";
    setTogglingSubReleaseId(sub.id);
    setActionError(null);
    setGradeNotice(null);
    try {
      const res = await setSubmissionGradeRelease(sub.id, nextStatus);
      setSubmissions((prev) =>
        prev.map((item) => (item.id === sub.id ? { ...item, ...res.submission } : item)),
      );
      const msg =
        nextStatus === "released"
          ? "已单独发布该生成绩，学生和家长现已可见。"
          : "已将该生成绩重新设为草稿隐藏状态。";
      setGradeNotice(msg);
      toast.success(msg);
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setTogglingSubReleaseId(null);
    }
  }

  async function handleCollectRubricTemplate() {
    if (!editingId || rubric.length === 0 || collectingRubric) return;
    setCollectingRubric(true);
    setAsgError(null);
    try {
      const res = await collectRubricFromAssignmentApi({
        assignmentId: editingId,
        title: titleZh.trim() ? `${titleZh.trim()}·量规` : undefined,
        scope: "personal",
        subjectCode: selectedClass?.subject || "",
      });
      toast.success(`已将量规收藏到模板库：「${res.template.title}」`);
      setAsgNotice(`已收藏到个人量规库：「${res.template.title}」`);
    } catch (err) {
      setAsgError(getLocalizedErrorMessage(err, t));
    } finally {
      setCollectingRubric(false);
    }
  }

  async function handlePreviewRegrade() {
    if (!activeAssignment || loadingRegradePreview) return;
    setLoadingRegradePreview(true);
    setActionError(null);
    setGradeNotice(null);
    try {
      const res = await previewRegradeAssignment(activeAssignment.id);
      setRegradePreview(res);
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoadingRegradePreview(false);
    }
  }

  async function handleExecuteRegrade() {
    if (!activeAssignment || executingRegrade) return;
    setExecutingRegrade(true);
    setActionError(null);
    setGradeNotice(null);
    try {
      const res = await executeRegradeAssignment(activeAssignment.id);
      setRegradePreview(null);
      await handleInspectSubmissions(activeAssignment);
      setGradeNotice(
        locale === "en"
          ? `Bulk regrade completed: ${res.affectedCount}/${res.totalSubmissions} submissions updated (avg delta ${res.averageDelta >= 0 ? "+" : ""}${res.averageDelta}).`
          : `批量重算完成：共更新 ${res.affectedCount}/${res.totalSubmissions} 份提交（平均分变化 ${res.averageDelta >= 0 ? "+" : ""}${res.averageDelta} 分），主观题评分已保留。`,
      );
      await onRefreshDashboard();
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setExecutingRegrade(false);
    }
  }

  async function handleReturnSubmissionSubmit() {
    if (!returnTargetSub || returningSub) return;
    setReturningSub(true);
    setActionError(null);
    setGradeNotice(null);
    try {
      const res = await returnSubmissionForRevision(
        returnTargetSub.id,
        returnReasonInput.trim() || t.loop7.returnedBannerTitle,
      );
      setSubmissions((prev) =>
        prev.map((item) =>
          item.id === returnTargetSub.id ? { ...item, ...res.submission } : item,
        ),
      );
      setReturnTargetSub(null);
      setReturnReasonInput("");
      setGradeNotice(t.loop7.returnSuccess);
      await onRefreshDashboard();
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setReturningSub(false);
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
        setSelectedSubId(null);
      }
      toast.success(t.recycleBin.deletedToBinToast, {
        action: {
          label: t.recycleBin.undoBtn,
          onClick: () => {
            void (async () => {
              try {
                await restoreRecycleBinItem("assignment", id);
                toast.success(t.recycleBin.restoredToast);
                await loadAssignments(selectedClassId);
                await onRefreshDashboard();
              } catch (restoreErr) {
                toast.error(getLocalizedErrorMessage(restoreErr, t));
              }
            })();
          },
        },
      });
      await loadAssignments(selectedClassId);
      await onRefreshDashboard();
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setBusyAssignmentId(null);
    }
  }

  // Wave 1: Do NOT directly overwrite teacher draftScores/draftFeedbacks — store suggestion for side-by-side comparison!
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
      setGradeNotice(
        suggestion.usedFallback
          ? locale === "zh-CN"
            ? "AI 服务降级：已返回参考模板，请结合学生作答人工核对后再决定是否采纳"
            : "AI fallback template returned — please review manually before adopting"
          : locale === "zh-CN"
            ? "AI 建议已生成，请在下方对比卡片中选择性采纳"
            : "AI suggestion ready — review and adopt selectively below",
      );
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, t.ai.errorMessage);
      setActionError(info.message);
      setActionErrorInfo(info);
    } finally {
      setAiGradingSubId(null);
    }
  }

  function handleAdoptAIGradeAll(sub: SubmissionItem, sug: AIGradeSuggestion) {
    const adoptedTotal = computeAdoptedTotalScore(sug);
    setDraftScores((prev) => ({ ...prev, [sub.id]: String(adoptedTotal) }));
    setDraftFeedbacks((prev) => ({ ...prev, [sub.id]: sug.feedback }));
    if (sug.rubricScores && sug.rubricScores.length > 0) {
      const map: Record<string, string> = {};
      for (const rs of sug.rubricScores) {
        map[rs.criterion] = String(rs.score);
      }
      setDraftRubricScores((prev) => ({ ...prev, [sub.id]: map }));
    }
    setGradeNotice(locale === "zh-CN" ? "已采纳全部 AI 评分建议到草稿" : "Adopted full AI suggestion");
  }

  function handleAdoptAIRubricOnly(sub: SubmissionItem, sug: AIGradeSuggestion) {
    if (!sug.rubricScores || sug.rubricScores.length === 0) return;
    const map: Record<string, string> = {};
    for (const rs of sug.rubricScores) {
      map[rs.criterion] = String(rs.score);
    }
    const total = computeAdoptedTotalScore(sug);
    setDraftRubricScores((prev) => ({ ...prev, [sub.id]: map }));
    setDraftScores((prev) => ({ ...prev, [sub.id]: String(total) }));
    setGradeNotice(locale === "zh-CN" ? "已采纳 AI Rubric 维度分并更新总分草稿" : "Adopted AI rubric scores");
  }

  function handleAdoptSingleAIRubric(sub: SubmissionItem, criterion: string, score: number) {
    setDraftRubricScores((prev) => {
      const nextMap = { ...(prev[sub.id] ?? {}), [criterion]: String(score) };
      const sum = Object.values(nextMap).reduce((acc, v) => acc + (Number(v) || 0), 0);
      setDraftScores((ds) => ({ ...ds, [sub.id]: String(Math.round(sum * 10) / 10) }));
      return { ...prev, [sub.id]: nextMap };
    });
  }

  function handleAppendAIFeedback(sub: SubmissionItem, feedbackText: string) {
    setDraftFeedbacks((prev) => {
      const existing = (prev[sub.id] ?? "").trim();
      const next = existing ? `${existing}\n${feedbackText}` : feedbackText;
      return { ...prev, [sub.id]: next };
    });
  }

  function handleInsertQuickComment(subId: string, text: string) {
    setDraftFeedbacks((prev) => {
      const existing = (prev[subId] ?? "").trim();
      const next = existing ? `${existing} ${text}` : text;
      return { ...prev, [subId]: next };
    });
  }

  function updateDraftQuestionScore(
    subId: string,
    questionId: string,
    patch: Partial<{ score: string; comment: string }>,
  ) {
    setDraftQuestionScores((prev) => {
      const subMap = { ...(prev[subId] ?? {}) };
      const current = subMap[questionId] ?? { score: "", comment: "" };
      subMap[questionId] = { ...current, ...patch };
      // Auto-recompute total draft score from per-question scores
      let total = 0;
      let hasAny = false;
      for (const entry of Object.values(subMap)) {
        const val = Number(entry.score);
        if (entry.score !== "" && Number.isFinite(val)) {
          total += val;
          hasAny = true;
        }
      }
      if (hasAny) {
        setDraftScores((ds) => ({ ...ds, [subId]: String(Math.round(total * 10) / 10) }));
      }
      return { ...prev, [subId]: subMap };
    });
  }

  const buildQuestionScoresPayload = useCallback(
    (subId: string): QuestionScoreItem[] | undefined => {
      const qList = activeAssignment?.questions ?? [];
      if (qList.length === 0) return undefined;
      const qMap = draftQuestionScores[subId];
      if (!qMap) return undefined;
      const items: QuestionScoreItem[] = [];
      for (const q of qList) {
        const entry = qMap[q.id];
        if (!entry || entry.score === "") continue;
        const val = Number(entry.score);
        if (!Number.isFinite(val)) continue;
        const maxPts = q.points > 0 ? q.points : 10;
        items.push({
          questionId: q.id,
          score: Math.max(0, Math.min(maxPts, val)),
          maxPoints: maxPts,
          autoGraded: entry.autoGraded,
          isCorrect: entry.isCorrect,
          comment: entry.comment?.trim() || undefined,
        });
      }
      return items.length > 0 ? items : undefined;
    },
    [activeAssignment, draftQuestionScores],
  );

  async function handleSavePerQuestionBatch() {
    if (!activeAssignment || !selectedQuestionId) return;
    const targets = submissions.filter((s) => !isUnsubmittedSubmission(s));
    const modified = targets.filter((s) => {
      const qEntry = draftQuestionScores[s.id]?.[selectedQuestionId];
      return qEntry && qEntry.score !== "" && Number.isFinite(Number(qEntry.score));
    });
    if (modified.length === 0) return;
    setSavingPerQuestion(true);
    setActionError(null);
    setGradeNotice(null);
    try {
      let savedCount = 0;
      for (const sub of modified) {
        const qPayload = buildQuestionScoresPayload(sub.id);
        const rubricPayload = buildRubricScoresPayload(sub.id);
        const rawScore = Number(draftScores[sub.id]);
        const res = await gradeSubmission(sub.id, {
          ...(Number.isFinite(rawScore) ? { score: rawScore } : {}),
          feedback: draftFeedbacks[sub.id] ?? "",
          ...(rubricPayload ? { rubricScores: rubricPayload } : {}),
          ...(qPayload ? { questionScores: qPayload } : {}),
        });
        setSubmissions((prev) =>
          prev.map((item) => (item.id === sub.id ? { ...item, ...res.submission } : item)),
        );
        savedCount += 1;
      }
      setGradeNotice(
        locale === "zh-CN"
          ? `已批量保存 ${savedCount} 位同学的本题评分`
          : `Saved scores for ${savedCount} students`,
      );
      void onRefreshDashboard();
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setSavingPerQuestion(false);
    }
  }

  async function handleCollectQuestionsToBank() {
    if (questions.length === 0) return;
    setCollectingToBank(true);
    setAsgError(null);
    try {
      const kps = knowledgePointsText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await collectQuestionsFromAssignmentApi({
        assignmentId: editingId ?? undefined,
        subject: selectedClass?.subject || t.common.defaultSubjectMath,
        gradeLevel: selectedClass?.gradeLevel ?? null,
        knowledgePoints: kps,
        questions: questions
          .filter((q) => q.prompt.trim().length > 0)
          .map((q) => ({
            prompt: q.prompt,
            type: q.type,
            options: q.options,
            answerKey: q.answerKey,
            points: q.points,
          })),
      });
      setAsgNotice(
        locale === "zh-CN"
          ? `已将 ${res.count} 道题目存入校本题库`
          : `Saved ${res.count} question(s) to School Question Bank`,
      );
    } catch (err) {
      setAsgError(getLocalizedErrorMessage(err, t));
    } finally {
      setCollectingToBank(false);
    }
  }

  // Filtered submissions list for left queue
  const filteredSubmissions = useMemo(() => {
    const q = subSearch.trim().toLowerCase();
    return submissions.filter((sub) => {
      if (subFilter === "pending" && sub.status !== "submitted" && sub.status !== "late") {
        return false;
      }
      if (subFilter === "missing" && !isUnsubmittedSubmission(sub)) return false;
      if (subFilter === "returned" && sub.status !== "returned") return false;
      if (subFilter === "graded" && sub.status !== "graded") return false;
      if (subFilter === "late" && sub.status !== "late" && !sub.isLate) return false;
      if (!q) return true;
      return (
        sub.studentName.toLowerCase().includes(q) ||
        sub.studentNameEn.toLowerCase().includes(q)
      );
    });
  }, [submissions, subFilter, subSearch]);

  const activeSubmission = useMemo(() => {
    return (
      filteredSubmissions.find((s) => s.id === selectedSubId) ??
      submissions.find((s) => s.id === selectedSubId) ??
      filteredSubmissions[0] ??
      null
    );
  }, [filteredSubmissions, submissions, selectedSubId]);

  const hasUnsavedDraft = useCallback(
    (sub: SubmissionItem) => {
      const savedScore = sub.score !== null ? String(sub.score) : "";
      const savedFb = sub.feedback ?? "";
      if (
        (draftScores[sub.id] ?? savedScore) !== savedScore ||
        (draftFeedbacks[sub.id] ?? savedFb) !== savedFb
      ) {
        return true;
      }
      const draftRubric = draftRubricScores[sub.id];
      const savedRubricMap: Record<string, string> = {};
      for (const rs of sub.rubricScores ?? []) {
        savedRubricMap[rs.criterion] = String(rs.score);
      }
      if (draftRubric) {
        const allKeys = new Set([
          ...Object.keys(savedRubricMap),
          ...Object.keys(draftRubric),
        ]);
        for (const key of allKeys) {
          if ((draftRubric[key] ?? "") !== (savedRubricMap[key] ?? "")) {
            return true;
          }
        }
      }
      return false;
    },
    [draftScores, draftFeedbacks, draftRubricScores],
  );

  const anyUnsavedGradingDraft = useMemo(
    () => submissions.some((s) => !isUnsubmittedSubmission(s) && hasUnsavedDraft(s)),
    [hasUnsavedDraft, submissions],
  );

  async function handleSelectAssignmentWithGuard(asg: AssignmentItem) {
    if (activeAssignment?.id === asg.id) return;
    if (anyUnsavedGradingDraft) {
      const ok = await confirm({
        title: t.teacher.unsavedDraftLeaveTitle,
        description: t.teacher.unsavedDraftLeaveDesc,
        confirmLabel: t.teacher.unsavedDraftContinueBtn,
        variant: "danger",
      });
      if (!ok) return;
    }
    setBatchConfirmFailures([]);
    void handleInspectSubmissions(asg);
  }

  async function handleSelectClassWithGuard(nextId: string) {
    if (nextId === selectedClassId) return;
    if (anyUnsavedGradingDraft) {
      const ok = await confirm({
        title: t.teacher.unsavedDraftLeaveTitle,
        description: t.teacher.unsavedDraftLeaveDesc,
        confirmLabel: t.teacher.unsavedDraftContinueBtn,
        variant: "danger",
      });
      if (!ok) return;
    }
    setBatchConfirmFailures([]);
    setSelectedClassId(nextId);
  }

  const buildRubricScoresPayload = useCallback(
    (subId: string): RubricScoreItem[] | undefined => {
      const rubricList = activeAssignment?.rubric ?? [];
      if (rubricList.length === 0) return undefined;
      const map = draftRubricScores[subId];
      if (!map) return undefined;
      const items: RubricScoreItem[] = [];
      for (const r of rubricList) {
        const raw = map[r.criterion];
        if (raw !== undefined && raw !== "") {
          const val = Number(raw);
          if (Number.isFinite(val)) {
            items.push({
              criterion: r.criterion,
              maxPoints: r.maxPoints,
              score: Math.max(0, Math.min(r.maxPoints, val)),
            });
          }
        }
      }
      return items.length > 0 ? items : undefined;
    },
    [activeAssignment, draftRubricScores],
  );

  // Draft-preserving single-student grade confirmation
  const handleConfirmGrade = useCallback(
    async (sub: SubmissionItem, advanceNext = false) => {
      const scoreNum = Number(draftScores[sub.id]);
      if (!Number.isFinite(scoreNum)) return;
      setSavingGradeSubId(sub.id);
      setGradeNotice(null);
      setActionError(null);
      try {
        const rubricScoresPayload = buildRubricScoresPayload(sub.id);
        const questionScoresPayload = buildQuestionScoresPayload(sub.id);
        const res = await gradeSubmission(sub.id, {
          score: scoreNum,
          feedback: draftFeedbacks[sub.id] ?? "",
          ...(rubricScoresPayload ? { rubricScores: rubricScoresPayload } : {}),
          ...(questionScoresPayload ? { questionScores: questionScoresPayload } : {}),
        });
        // Update ONLY this student locally — preserve all other students' unsaved drafts!
        setSubmissions((prev) =>
          prev.map((item) => (item.id === sub.id ? { ...item, ...res.submission } : item)),
        );
        setDraftScores((prev) => ({
          ...prev,
          [sub.id]: res.submission.score !== null ? String(res.submission.score) : String(scoreNum),
        }));
        setDraftFeedbacks((prev) => ({
          ...prev,
          [sub.id]: res.submission.feedback ?? draftFeedbacks[sub.id] ?? "",
        }));
        setGradeNotice(t.teacher.subGradedSuccess);

        if (advanceNext) {
          const idx = filteredSubmissions.findIndex((s) => s.id === sub.id);
          if (idx >= 0 && idx < filteredSubmissions.length - 1) {
            setSelectedSubId(filteredSubmissions[idx + 1].id);
          }
        }
        void onRefreshDashboard();
      } catch (err) {
        setActionError(getLocalizedErrorMessage(err, t));
      } finally {
        setSavingGradeSubId(null);
      }
    },
    [
      buildRubricScoresPayload,
      draftFeedbacks,
      draftScores,
      filteredSubmissions,
      onRefreshDashboard,
      t,
    ],
  );

  // Batch AI Pre-Grade (max 2 concurrent, cancellable)
  async function handleBatchAiPreGrade() {
    const candidates = submissions.filter(
      (s) => !isUnsubmittedSubmission(s) && (s.status === "submitted" || s.status === "late"),
    );
    if (candidates.length === 0) return;

    batchCancelRef.current = false;
    setBatchAiProgress({ done: 0, total: candidates.length });
    setActionError(null);
    setGradeNotice(null);

    const providerCfg = getActiveProviderRequestConfig(aiSettings);
    let cursor = 0;
    let completed = 0;
    let appliedCount = 0;
    let fallbackCount = 0;
    let emptyGuardCount = 0;

    async function worker() {
      while (cursor < candidates.length && !batchCancelRef.current) {
        const sub = candidates[cursor++];
        try {
          const { suggestion } = await requestAIGradeSuggestion(sub.id, {
            ...providerCfg,
            locale,
          });
          if (batchCancelRef.current) break;
          setAiSuggestions((prev) => ({ ...prev, [sub.id]: suggestion }));
          if (shouldAutoApplyBatchSuggestion(suggestion)) {
            appliedCount += 1;
            const totalScore = computeAdoptedTotalScore(suggestion);
            setDraftScores((prev) => ({ ...prev, [sub.id]: String(totalScore) }));
            setDraftFeedbacks((prev) => ({ ...prev, [sub.id]: suggestion.feedback }));
            if (suggestion.rubricScores && suggestion.rubricScores.length > 0) {
              const rubricMap: Record<string, string> = {};
              for (const rs of suggestion.rubricScores) {
                rubricMap[rs.criterion] = String(rs.score);
              }
              setDraftRubricScores((prev) => ({ ...prev, [sub.id]: rubricMap }));
            }
          } else if (
            suggestion.emptySubmissionGuard ||
            suggestion.model === "deterministic-empty-guard"
          ) {
            emptyGuardCount += 1;
          } else {
            fallbackCount += 1;
          }
        } catch (err) {
          const info = getLocalizedErrorInfo(err, t, t.ai.errorMessage);
          setActionError(info.message);
          setActionErrorInfo(info);
        } finally {
          completed += 1;
          setBatchAiProgress({ done: completed, total: candidates.length });
        }
      }
    }

    await Promise.all([worker(), worker()]);
    setBatchAiProgress(null);
    if (!batchCancelRef.current && (fallbackCount > 0 || emptyGuardCount > 0)) {
      const reviewReasonsZh: string[] = [];
      const reviewReasonsEn: string[] = [];
      if (emptyGuardCount > 0) {
        reviewReasonsZh.push(`${emptyGuardCount} 份触发空卷保护未自动回填 0 分`);
        reviewReasonsEn.push(`${emptyGuardCount} empty-submission guard item(s) skipped from auto-filling 0`);
      }
      if (fallbackCount > 0) {
        reviewReasonsZh.push(`${fallbackCount} 份因 AI 降级未自动覆盖草稿`);
        reviewReasonsEn.push(`${fallbackCount} fallback template(s) skipped`);
      }
      setGradeNotice(
        locale === "zh-CN"
          ? `批量预批改完成：已填入 ${appliedCount} 份有效 AI 建议；另有 ${reviewReasonsZh.join("、")}，请人工复核。`
          : `Batch pre-grading finished: applied ${appliedCount} valid AI suggestion(s); ${reviewReasonsEn.join("; ")}, requiring manual review.`,
      );
    }
  }

  // Batch Confirm all submissions that have valid draft scores and unsaved changes
  const draftableSubmissions = useMemo(() => {
    return submissions.filter((s) => {
      if (isUnsubmittedSubmission(s)) return false;
      const rawScore = draftScores[s.id];
      if (!rawScore || !Number.isFinite(Number(rawScore))) return false;
      return hasUnsavedDraft(s) || s.status !== "graded";
    });
  }, [submissions, draftScores, hasUnsavedDraft]);

  async function handleBatchConfirmDrafts(targetSubs?: SubmissionItem[]) {
    const queue = targetSubs ?? draftableSubmissions;
    if (queue.length === 0) return;
    setBatchConfirming(true);
    setBatchConfirmProgress({ done: 0, total: queue.length });
    setBatchConfirmFailures([]);
    setActionError(null);
    setGradeNotice(null);
    let succeeded = 0;
    const failures: Array<{ subId: string; studentName: string; reason: string }> = [];
    try {
      for (let i = 0; i < queue.length; i += 1) {
        const sub = queue[i];
        const scoreNum = Number(draftScores[sub.id]);
        if (!Number.isFinite(scoreNum)) {
          setBatchConfirmProgress({ done: i + 1, total: queue.length });
          continue;
        }
        try {
          const rubricScoresPayload = buildRubricScoresPayload(sub.id);
          const res = await gradeSubmission(sub.id, {
            score: scoreNum,
            feedback: draftFeedbacks[sub.id] ?? "",
            ...(rubricScoresPayload ? { rubricScores: rubricScoresPayload } : {}),
          });
          setSubmissions((prev) =>
            prev.map((item) => (item.id === sub.id ? { ...item, ...res.submission } : item)),
          );
          succeeded += 1;
        } catch (err) {
          failures.push({
            subId: sub.id,
            studentName: pick(sub.studentName, sub.studentNameEn),
            reason: getLocalizedErrorMessage(err, t),
          });
        } finally {
          setBatchConfirmProgress({ done: i + 1, total: queue.length });
        }
      }
      if (failures.length === 0) {
        setGradeNotice(t.teacher.subGradedSuccess);
      } else {
        setBatchConfirmFailures(failures);
        const names = failures.map((f) => f.studentName).join(", ");
        setActionError(
          t.teacher.batchConfirmPartialSummary
            .replace("{succeeded}", String(succeeded))
            .replace("{failed}", String(failures.length))
            .replace("{names}", names),
        );
      }
      if (succeeded > 0) {
        await onRefreshDashboard();
      }
    } finally {
      setBatchConfirming(false);
      setBatchConfirmProgress(null);
    }
  }

  // Keyboard shortcuts: J/K navigate student queue, Cmd/Ctrl+Enter saves & advances
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (drawerOpen || lightboxUrl) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isInputFocused = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && activeSubmission) {
        if (!isUnsubmittedSubmission(activeSubmission)) {
          e.preventDefault();
          void handleConfirmGrade(activeSubmission, true);
        }
        return;
      }

      if (isInputFocused || filteredSubmissions.length === 0) return;
      if (e.key === "j" || e.key === "J") {
        e.preventDefault();
        const idx = filteredSubmissions.findIndex((s) => s.id === activeSubmission?.id);
        const nextIdx = idx < 0 ? 0 : Math.min(filteredSubmissions.length - 1, idx + 1);
        setSelectedSubId(filteredSubmissions[nextIdx].id);
      } else if (e.key === "k" || e.key === "K") {
        e.preventDefault();
        const idx = filteredSubmissions.findIndex((s) => s.id === activeSubmission?.id);
        const prevIdx = idx <= 0 ? 0 : idx - 1;
        setSelectedSubId(filteredSubmissions[prevIdx].id);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeSubmission, drawerOpen, filteredSubmissions, handleConfirmGrade, lightboxUrl]);

  const rubricSum = useMemo(
    () => rubric.reduce((acc, r) => acc + (Number(r.maxPoints) || 0), 0),
    [rubric],
  );

  const pendingToGradeCount = useMemo(
    () =>
      submissions.filter(
        (s) => !isUnsubmittedSubmission(s) && (s.status === "submitted" || s.status === "late"),
      ).length,
    [submissions],
  );

  const gradedCount = useMemo(
    () => submissions.filter((s) => s.status === "graded").length,
    [submissions],
  );

  const lateCount = useMemo(
    () => submissions.filter((s) => s.status === "late" || Boolean(s.isLate)).length,
    [submissions],
  );

  const missingCount = useMemo(
    () => submissions.filter((s) => isUnsubmittedSubmission(s)).length,
    [submissions],
  );

  const returnedCount = useMemo(
    () => submissions.filter((s) => s.status === "returned").length,
    [submissions],
  );

  const statusBadge = (status: AssignmentItem["status"]) => {
    if (status === "published") {
      return (
        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-700">
          {t.common.assignmentPublished}
        </span>
      );
    }
    if (status === "closed") {
      return (
        <span className="rounded-full bg-[var(--surface-hover)] px-2 py-0.5 text-xs font-semibold text-[var(--ink-secondary)]">
          {t.common.assignmentClosed}
        </span>
      );
    }
    return (
      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
        {t.common.assignmentDraft}
      </span>
    );
  };

  return (
    <div className="space-y-3">
      <AiPrefillBanner
        appliedDraft={asgDraftConsumer.appliedDraft}
        canUndo={asgDraftConsumer.canUndo}
        onUndo={asgDraftConsumer.undoDraft}
        onDismiss={asgDraftConsumer.dismissBanner}
      />
      {/* In-Place Contextual AI Bar for Assignment Design, Grading Rubric & Class Summary */}
      <InlineContextualAgentBar
        slotId="teacher-grading-ai"
        role="teacher"
        compact
        title={
          locale === "en"
            ? "In-Place Assignment & Grading AI"
            : "作业布置与批改 · 原位 AI 协作"
        }
        subtitle={
          activeAssignment
            ? locale === "en"
              ? `Current focus: ${pick(activeAssignment.titleZh, activeAssignment.titleEn)}`
              : `当前聚焦作业：${pick(activeAssignment.titleZh, activeAssignment.titleEn)}`
            : locale === "en"
              ? "Generate questions, rubric suggestions, or class summaries right here"
              : "就地生成分层出题思路、评分建议与班级作业学情总结，支持一键采纳"
        }
        transientEntity={
          activeAssignment
            ? {
                type: "assignment",
                id: activeAssignment.id,
                label: pick(activeAssignment.titleZh, activeAssignment.titleEn),
                sublabel: activeAssignment.dueAt || undefined,
              }
            : undefined
        }
        actions={[
          {
            id: "ai-question-ideas",
            label: locale === "en" ? "AI Question Ideas" : "一键 AI 出题思路",
            prompt: activeAssignment
              ? locale === "en"
                ? `Design 3 tiered follow-up practice questions (basic, standard, challenge) aligned with "${pick(activeAssignment.titleZh, activeAssignment.titleEn)}".`
                : `请结合当前作业《${pick(activeAssignment.titleZh, activeAssignment.titleEn)}》的知识点，设计 3 道分层巩固题（基础/提升/拓展）及评分要点。`
              : locale === "en"
                ? "Design 3 tiered homework questions with scoring criteria for the current class."
                : "请为当前班级设计 3 道分层作业题（基础/巩固/拓展）并附简明评分要点。",
          },
          {
            id: "ai-grading-rubric",
            label: locale === "en" ? "Scoring & Feedback Tips" : "生成评分建议与评语",
            prompt: activeAssignment
              ? locale === "en"
                ? `Provide concise scoring rubric suggestions and 3 encouraging tiered feedback templates for "${pick(activeAssignment.titleZh, activeAssignment.titleEn)}".`
                : `请为作业《${pick(activeAssignment.titleZh, activeAssignment.titleEn)}》生成简明评分建议及 3 条鼓励式分层评语（优秀/巩固/待订正）。`
              : locale === "en"
                ? "Generate concise grading criteria and encouraging feedback templates for this class."
                : "请生成简明的作业评分标准与 3 条鼓励式批改评语模板。",
          },
          {
            id: "ai-class-summary",
            label: locale === "en" ? "Class Submission Summary" : "班级作业学情总结",
            prompt: activeAssignment
              ? locale === "en"
                ? `Summarize class performance, submission status, and key remediation focus for "${pick(activeAssignment.titleZh, activeAssignment.titleEn)}".`
                : `请总结当前班级在作业《${pick(activeAssignment.titleZh, activeAssignment.titleEn)}》上的提交与作答情况，并提炼讲评重点。`
              : locale === "en"
                ? "Summarize recent assignment completion trends and key teaching focus areas for this class."
                : "请总结当前班级近期作业整体完成情况与共性薄弱点，给出讲评建议。",
          },
        ]}
        onApplyResult={(text) => {
          if (drawerOpen) {
            setDescriptionZh((prev) => (prev ? `${prev}\n\n${text}` : text));
          } else {
            setEditingId(null);
            setDescriptionZh(text);
            setDrawerOpen(true);
          }
        }}
        applyLabel={
          drawerOpen
            ? locale === "en"
              ? "Append to Assignment"
              : "采纳到作业说明"
            : locale === "en"
              ? "Use in New Assignment"
              : "采纳并新建作业"
        }
        testId="teacher-grading-inline-ai"
      />
      {/* Compact Command Bar: Class Selector + View Switcher + New Assignment */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2.5 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2">
          {workspaceView === "grading" && activeAssignment ? (
            <>
              <button
                type="button"
                data-testid="grading-back-to-list-btn"
                onClick={() => setWorkspaceView("list")}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>{locale === "zh-CN" ? "返回作业列表" : "Back to List"}</span>
              </button>
              <span className="hidden h-4 w-px bg-[var(--surface-border)] sm:inline-block" />
              <span className="max-w-[260px] truncate text-sm font-semibold text-[var(--ink-primary)]">
                {pick(activeAssignment.titleZh, activeAssignment.titleEn)}
              </span>
            </>
          ) : (
            <div className="flex items-center gap-1.5">
              <ClipboardCheck className="h-4 w-4 text-[var(--role-soft-ink)]" />
              <select
                value={selectedClassId}
                onChange={(e) => void handleSelectClassWithGuard(e.target.value)}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              >
                {classes.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {pick(cls.className, cls.classNameEn)}
                  </option>
                ))}
              </select>
            </div>
          )}

          {workspaceView === "grading" && activeAssignment && pendingToGradeCount > 0 && (
            batchAiProgress ? (
              <div className="inline-flex items-center gap-2 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-1.5 text-xs font-medium text-[var(--role-soft-ink)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span className="tabular-nums">
                  {t.teacher.subBatchAiProgress
                    .replace("{done}", String(batchAiProgress.done))
                    .replace("{total}", String(batchAiProgress.total))}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    batchCancelRef.current = true;
                  }}
                  className="rounded-md bg-[var(--surface-card)] px-2 py-0.5 text-xs font-semibold text-[var(--tone-danger-ink)] hover:opacity-90"
                >
                  {t.teacher.subBatchAiCancelBtn}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void handleBatchAiPreGrade()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {t.teacher.subBatchAiBtn} ({pendingToGradeCount})
                </span>
              </button>
            )
          )}

          {workspaceView === "grading" && activeAssignment && draftableSubmissions.length > 0 && (
            <button
              type="button"
              disabled={batchConfirming}
              onClick={() => void handleBatchConfirmDrafts()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span className="tabular-nums">
                {batchConfirming && batchConfirmProgress
                  ? t.teacher.batchConfirmProgressLabel
                      .replace("{done}", String(batchConfirmProgress.done))
                      .replace("{total}", String(batchConfirmProgress.total))
                  : `${t.teacher.subBatchConfirmBtn} (${draftableSubmissions.length})`}
              </span>
            </button>
          )}
          {workspaceView === "grading" && batchConfirmFailures.length > 0 && !batchConfirming && (
            <button
              type="button"
              onClick={() => {
                const failedIds = new Set(batchConfirmFailures.map((f) => f.subId));
                const retrySubs = submissions.filter((s) => failedIds.has(s.id));
                void handleBatchConfirmDrafts(retrySubs);
              }}
              className="inline-flex items-center gap-1 rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--tone-danger-ink)] hover:opacity-90"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>
                {t.teacher.batchConfirmRetryFailedBtn} ({batchConfirmFailures.length})
              </span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {assignments.length > 0 && (
            <div
              role="tablist"
              aria-label={locale === "zh-CN" ? "作业工作台视图" : "Assignment workbench view"}
              className="inline-flex rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-0.5 text-xs font-semibold"
            >
              <button
                type="button"
                role="tab"
                data-testid="assignments-tab-list"
                aria-selected={workspaceView === "list"}
                onClick={() => setWorkspaceView("list")}
                className={`rounded-lg px-2.5 py-1 transition ${
                  workspaceView === "list"
                    ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xs"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {locale === "zh-CN" ? "作业列表" : "Assignments"}
              </button>
              <button
                type="button"
                role="tab"
                data-testid="assignments-tab-grading"
                aria-selected={workspaceView === "grading"}
                disabled={!activeAssignment}
                onClick={() => setWorkspaceView("grading")}
                className={`rounded-lg px-2.5 py-1 transition disabled:opacity-45 ${
                  workspaceView === "grading"
                    ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xs"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {locale === "zh-CN" ? "沉浸批改台" : "Grading Bench"}
              </button>
            </div>
          )}
          {selectedClassId && workspaceView === "list" && (
            <button
              type="button"
              onClick={() => setStudyGroupsDrawerOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] shadow-2xs transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)]/50 hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <Users className="h-3.5 w-3.5" />
              <span>
                {t.assignmentPolicy.manageStudyGroupsBtn}
                {studyGroups.length > 0 ? ` (${studyGroups.length})` : ""}
              </span>
            </button>
          )}
          <SandboxWriteGuard hint={t.auth.sandboxReadOnlyCreateAssignmentHint}>
            <button
              type="button"
              data-testid="asg-new-drawer-btn"
              disabled={isSandbox}
              aria-disabled={isSandbox || undefined}
              onClick={() => {
                resetForm();
                setDrawerOpen(true);
              }}
              className={`inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-[var(--role-primary-hover)] disabled:opacity-55 ${
                isSandbox ? "pointer-events-none" : ""
              }`}
            >
              {isSandbox ? <Lock className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              <span>{t.teacher.asgNewDrawerBtn}</span>
            </button>
          </SandboxWriteGuard>
        </div>
      </div>

      {loadError && (
        <InlineErrorAlert
          message={loadError}
          errorCode={loadErrorInfo?.code}
          requestId={loadErrorInfo?.requestId}
          retryLabel={t.common.retry}
          onRetry={() => void loadAssignments(selectedClassId)}
        />
      )}
      {actionError && (
        <InlineErrorAlert
          message={actionError}
          errorCode={actionErrorInfo?.code}
          requestId={actionErrorInfo?.requestId}
          dismissLabel={t.common.dismiss}
          onDismiss={() => {
            setActionError(null);
            setActionErrorInfo(null);
          }}
        />
      )}

      {/* View 1: Clean Assignments Directory Grid */}
      {(workspaceView === "list" || !activeAssignment) && (
      <section
        data-testid="assignments-view-list"
        className="ll-paper rounded-2xl border border-[var(--ll-border)] p-4 shadow-2xs"
      >
        {loading ? (
          <CardListSkeleton count={3} />
        ) : assignments.length === 0 ? (
          <EmptyState
            illustration="assignments"
            title={t.teacher.asgEmptyList}
            compact
            action={
              <SandboxWriteGuard hint={t.auth.sandboxReadOnlyCreateAssignmentHint}>
                <button
                  type="button"
                  disabled={isSandbox}
                  aria-disabled={isSandbox || undefined}
                  onClick={() => {
                    resetForm();
                    setDrawerOpen(true);
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-55 ${
                    isSandbox ? "pointer-events-none" : ""
                  }`}
                >
                  {isSandbox ? <Lock className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                  <span>{t.teacher.asgNewDrawerBtn}</span>
                </button>
              </SandboxWriteGuard>
            }
          />
        ) : (
          <ContentFadeIn className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {assignments.map((asg) => {
              const isSelected = activeAssignment?.id === asg.id;
              return (
                <IndexCard
                  key={asg.id}
                  ribbon={isSelected ? "pen" : "accent"}
                  ruled={false}
                  onClick={() => {
                    void handleSelectAssignmentWithGuard(asg);
                    setWorkspaceView("grading");
                  }}
                  className={`ll-pressable group flex cursor-pointer flex-col justify-between ${
                    isSelected
                      ? "border-[var(--role-primary)] ring-1 ring-[var(--role-border)]"
                      : "hover:border-[var(--role-border)]"
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5">
                        {statusBadge(asg.status)}
                        <span className="rounded bg-[var(--role-soft)] px-1.5 py-0.5 text-xs font-medium text-[var(--role-soft-ink)]">
                          {getAssignmentCategoryLabel(asg.assignmentType, locale === "zh-CN")}
                        </span>
                        {asg.isScheduled && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-700">
                            <Clock className="h-2.5 w-2.5" />
                            {t.loop7.scheduledBadge}
                          </span>
                        )}
                        {asg.targetStudentIds && asg.targetStudentIds.length > 0 && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-700">
                            <Users className="h-2.5 w-2.5" />
                            {t.assignmentPolicy.targetingBadge.replace(
                              "{count}",
                              String(asg.targetStudentIds.length),
                            )}
                          </span>
                        )}
                      </div>
                      <div
                        className="flex items-center gap-0.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {asg.isScheduled && (
                          <button
                            type="button"
                            disabled={busyAssignmentId === asg.id}
                            onClick={() => void handlePublishNow(asg)}
                            className="rounded bg-violet-600 px-1.5 py-0.5 text-xs font-semibold text-white hover:bg-violet-700"
                          >
                            {t.loop7.publishNowBtn}
                          </button>
                        )}
                        {asg.status === "draft" && (
                          <button
                            type="button"
                            disabled={busyAssignmentId === asg.id}
                            onClick={() => void handleStatusQuickChange(asg, "published")}
                            className="rounded bg-[var(--role-primary)] px-1.5 py-0.5 text-xs font-semibold text-[var(--role-primary-ink)] hover:bg-[var(--role-primary-hover)]"
                          >
                            {t.teacher.asgPublishBtn}
                          </button>
                        )}
                        {asg.status === "published" && !asg.isScheduled && (
                          <button
                            type="button"
                            disabled={busyAssignmentId === asg.id}
                            onClick={() => void handleStatusQuickChange(asg, "closed")}
                            className="rounded border border-[var(--surface-border)] bg-[var(--surface-card)] px-1.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                          >
                            {t.teacher.asgCloseBtn}
                          </button>
                        )}
                        {classes.length > 1 && (
                          <button
                            type="button"
                            onClick={() => {
                              setCloneSourceAsg(asg);
                              setCloneClassIds([]);
                            }}
                            title={t.loop7.cloneAssignmentBtn}
                            className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-card)] hover:text-[var(--role-soft-ink)]"
                          >
                            <CopyPlus className="h-3 w-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => startEditAssignment(asg)}
                          title={t.teacher.asgEditTitle}
                          className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-card)] hover:text-[var(--role-soft-ink)]"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteAssignment(asg.id)}
                          title={t.teacher.lpDeleteBtn}
                          className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-card)] hover:text-rose-600"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <p className="mt-1.5 truncate text-xs font-bold text-[var(--ink-primary)]">
                      {pick(asg.titleZh, asg.titleEn)}
                    </p>
                    {(asg.textbookTitle || asg.chapterTitle) && (
                      <p className="mt-1 flex items-center gap-1 truncate text-xs font-medium text-sky-700">
                        <BookOpen className="h-3 w-3 shrink-0" />
                        <span className="truncate">
                          {[
                            asg.textbookTitle ? pick(asg.textbookTitle, asg.textbookTitleEn) : null,
                            asg.chapterTitle ? pick(asg.chapterTitle, asg.chapterTitleEn) : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </p>
                    )}
                    {asg.knowledgePoints && asg.knowledgePoints.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {asg.knowledgePoints.slice(0, 2).map((kp, idx) => (
                          <span
                            key={idx}
                            className="rounded bg-[var(--role-soft)] px-1.5 py-0.5 text-xs text-[var(--role-soft-ink)]"
                          >
                            {kp}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs text-[var(--ink-muted)] tabular-nums">
                    <span>{formatLocalDate(asg.dueAt, locale)}</span>
                    <span
                      data-testid="assignment-card-submitted-badge"
                      className="font-semibold text-[var(--ink-secondary)]"
                    >
                      {t.teacher.asgSubmittedPrefix} {asg.submittedCount ?? 0}/{asg.totalStudents ?? 0}
                    </span>
                  </div>
                </IndexCard>
              );
            })}
          </ContentFadeIn>
        )}
      </section>
      )}

      {/* View 2: Immersive Split-Pane Grading Workspace (Per-Student or Per-Question Mode) */}
      {workspaceView === "grading" && activeAssignment && (
        <div data-testid="assignments-view-grading" className="space-y-3">
          {(activeAssignment.questions?.length ?? 0) > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2.5 shadow-2xs">
              <div className="inline-flex rounded-xl bg-[var(--surface-muted)] p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setGradingMode("student")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition ${
                    gradingMode === "student"
                      ? "bg-[var(--surface-card)] text-[var(--role-soft-ink)] shadow-2xs"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <Users className="h-3.5 w-3.5" />
                  <span>{locale === "zh-CN" ? "按人批改" : "By Student"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGradingMode("question");
                    if (!selectedQuestionId && activeAssignment.questions?.[0]) {
                      setSelectedQuestionId(activeAssignment.questions[0].id);
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition ${
                    gradingMode === "question"
                      ? "bg-[var(--surface-card)] text-[var(--role-soft-ink)] shadow-2xs"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <ListChecks className="h-3.5 w-3.5" />
                  <span>{locale === "zh-CN" ? "按题批改" : "By Question"}</span>
                </button>
              </div>
              {gradingMode === "question" && (
                <div className="flex items-center gap-2 text-xs text-[var(--ink-muted)]">
                  <span>
                    {locale === "zh-CN"
                      ? "快捷键：Alt+↑/↓ 切换题目 · 与按人批改共享草稿"
                      : "Shortcuts: Alt+Up/Down switch question · Shared draft state"}
                  </span>
                  <button
                    type="button"
                    disabled={savingPerQuestion}
                    onClick={() => void handleSavePerQuestionBatch()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>
                      {savingPerQuestion
                        ? t.common.saving
                        : locale === "zh-CN"
                          ? "批量保存本题评分"
                          : "Batch Save Question"}
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}

          {gradingMode === "question" && (activeAssignment.questions?.length ?? 0) > 0 ? (
            <div
              className="grid gap-4 lg:grid-cols-12"
              onKeyDown={(e) => {
                if (e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                  const qList = activeAssignment.questions ?? [];
                  const curIdx = qList.findIndex((q) => q.id === selectedQuestionId);
                  if (curIdx >= 0) {
                    const nextIdx =
                      e.key === "ArrowDown"
                        ? Math.min(qList.length - 1, curIdx + 1)
                        : Math.max(0, curIdx - 1);
                    setSelectedQuestionId(qList[nextIdx].id);
                  }
                }
              }}
            >
              {/* Left: Question List */}
              <aside className="flex flex-col rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3.5 shadow-2xs lg:col-span-4">
                <div className="mb-2.5 flex items-center justify-between">
                  <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                    {locale === "zh-CN" ? "题目列表" : "Questions"} ({activeAssignment.questions?.length ?? 0})
                  </h3>
                  {gradeNotice && (
                    <span className="text-xs font-medium text-emerald-700">{gradeNotice}</span>
                  )}
                </div>
                <div className="space-y-1.5">
                  {(activeAssignment.questions ?? []).map((q, idx) => {
                    const active = q.id === selectedQuestionId;
                    const submittedList = submissions.filter((s) => !isUnsubmittedSubmission(s));
                    const gradedForQ = submittedList.filter((s) => {
                      const entry = draftQuestionScores[s.id]?.[q.id];
                      return entry && entry.score !== "";
                    }).length;
                    const isObj = ["multiple-choice", "single_choice", "multiple_choice", "true_false"].includes(
                      q.type,
                    );
                    return (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() => setSelectedQuestionId(q.id)}
                        className={`w-full rounded-xl border p-2.5 text-left transition ${
                          active
                            ? "border-[var(--role-primary)] bg-[var(--role-soft)]/80 ring-1 ring-[var(--role-border)]"
                            : "border-[var(--surface-border)] bg-[var(--surface-muted)]/40 hover:border-[var(--role-border)] hover:bg-[var(--surface-card)]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-bold text-[var(--role-soft-ink)]">Q{idx + 1}</span>
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-xs font-medium ${
                                isObj
                                  ? "bg-emerald-50 text-emerald-700"
                                  : "bg-amber-50 text-amber-700"
                              }`}
                            >
                              {isObj
                                ? locale === "zh-CN"
                                  ? "客观题"
                                  : "Obj"
                                : locale === "zh-CN"
                                  ? "主观题"
                                  : "Subj"}
                            </span>
                            <span className="text-[var(--ink-muted)] tabular-nums">
                              {gradedForQ}/{submittedList.length}
                            </span>
                          </div>
                        </div>
                        <p className="mt-1 line-clamp-2 text-xs text-[var(--ink-secondary)]">{q.prompt}</p>
                        <div className="mt-1 text-xs text-[var(--ink-muted)]">
                          {q.points} {t.teacher.asgPointsUnit}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </aside>

              {/* Right: All Students' Answers for Selected Question */}
              <section className="space-y-3 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs lg:col-span-8">
                {(() => {
                  const q = (activeAssignment.questions ?? []).find((x) => x.id === selectedQuestionId);
                  if (!q) return null;
                  const submittedList = submissions.filter((s) => !isUnsubmittedSubmission(s));
                  return (
                    <>
                      <div className="rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/50 p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[var(--role-soft-ink)]">
                            {locale === "zh-CN" ? "当前批改题目" : "Selected Question"} ({q.points}{" "}
                            {t.teacher.asgPointsUnit})
                          </span>
                          {q.answerKey && (
                            <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
                              {locale === "zh-CN" ? `参考答案：${q.answerKey}` : `Key: ${q.answerKey}`}
                            </span>
                          )}
                        </div>
                        <div className="mt-1.5 text-sm text-[var(--ink-primary)]">
                          <RichContentRenderer content={q.prompt} compact />
                        </div>
                      </div>

                      {submittedList.length === 0 ? (
                        <EmptyState
                          illustration="assignments"
                          title={
                            locale === "zh-CN" ? "暂无学生提交答卷" : "No student submissions yet"
                          }
                          compact
                        />
                      ) : (
                        <div className="space-y-2.5">
                          {submittedList.map((sub) => {
                            const ans = sub.quizAnswers?.find((a) => a.questionId === q.id);
                            const qDraft = draftQuestionScores[sub.id]?.[q.id] ?? {
                              score: "",
                              comment: "",
                            };
                            return (
                              <div
                                key={sub.id}
                                className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/50 p-3.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <span className="text-sm font-semibold text-[var(--ink-primary)]">
                                      {pick(sub.studentName, sub.studentNameEn)}
                                    </span>
                                    {qDraft.autoGraded && (
                                      <span
                                        className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                                          qDraft.isCorrect
                                            ? "bg-emerald-100 text-emerald-700"
                                            : "bg-rose-100 text-rose-700"
                                        }`}
                                      >
                                        {qDraft.isCorrect
                                          ? locale === "zh-CN"
                                            ? "客观题自动判对"
                                            : "Auto Correct"
                                          : locale === "zh-CN"
                                            ? "客观题自动判错"
                                            : "Auto Wrong"}
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-xs text-[var(--ink-muted)]">
                                      {locale === "zh-CN" ? "得分" : "Score"}
                                    </span>
                                    <input
                                      type="number"
                                      min={0}
                                      max={q.points || 100}
                                      step="0.5"
                                      value={qDraft.score}
                                      onChange={(e) =>
                                        updateDraftQuestionScore(sub.id, q.id, {
                                          score: e.target.value,
                                        })
                                      }
                                      className="w-20 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2 py-1 text-right text-xs font-bold text-[var(--role-soft-ink)] tabular-nums focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                                    />
                                    <span className="text-xs text-[var(--ink-muted)]">/ {q.points}</span>
                                  </div>
                                </div>
                                <div className="mt-2 rounded-lg bg-[var(--surface-card)] p-2.5 text-xs text-[var(--ink-primary)]">
                                  {ans?.answer ? (
                                    <RichContentRenderer content={ans.answer} compact />
                                  ) : sub.content ? (
                                    <RichContentRenderer content={sub.content} compact />
                                  ) : (
                                    <span className="italic text-[var(--ink-muted)]">
                                      {t.teacher.subNoContent}
                                    </span>
                                  )}
                                </div>
                                <div className="mt-2 flex items-center gap-2">
                                  <input
                                    type="text"
                                    value={qDraft.comment}
                                    onChange={(e) =>
                                      updateDraftQuestionScore(sub.id, q.id, {
                                        comment: e.target.value,
                                      })
                                    }
                                    placeholder={
                                      locale === "zh-CN"
                                        ? "本题评语（选填，将用于逐题共性错误分析）"
                                        : "Per-question note (optional)"
                                    }
                                    className="flex-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </>
                  );
                })()}
              </section>
            </div>
          ) : (
        <div className="grid gap-3 lg:h-[calc(100vh-425px)] lg:min-h-[340px] lg:max-h-[640px] lg:grid-cols-12">
          {/* Left Pane: Student Submission Queue */}
          <aside className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs lg:col-span-4">
            <div className="mb-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="truncate text-sm font-bold text-[var(--ink-primary)]">
                  {pick(activeAssignment.titleZh, activeAssignment.titleEn)}
                </h3>
                <span
                  data-testid="grading-queue-progress-badge"
                  className="shrink-0 rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] tabular-nums"
                >
                  {t.teacher.subGradedPrefix} {gradedCount}/{submissions.length}
                </span>
              </div>
              {(activeAssignment.textbookTitle || activeAssignment.chapterTitle) && (
                <p className="mt-1 inline-flex max-w-full items-center gap-1 rounded-md bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-700">
                  <BookOpen className="h-3 w-3 shrink-0" />
                  <span className="truncate">
                    {[
                      activeAssignment.textbookTitle
                        ? pick(activeAssignment.textbookTitle, activeAssignment.textbookTitleEn)
                        : null,
                      activeAssignment.chapterTitle
                        ? pick(activeAssignment.chapterTitle, activeAssignment.chapterTitleEn)
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </p>
              )}
              {activeAssignment.knowledgePoints && activeAssignment.knowledgePoints.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {activeAssignment.knowledgePoints.map((kp, idx) => (
                    <span
                      key={idx}
                      className="rounded-md bg-[var(--role-soft)] px-1.5 py-0.5 text-xs font-medium text-[var(--role-soft-ink)]"
                    >
                      {kp}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Filter Tabs */}
            <div className="mb-2.5 grid grid-cols-3 gap-1 rounded-xl bg-[var(--surface-muted)] p-1 text-xs font-semibold">
              {(
                [
                  ["all", t.teacher.subFilterAll, submissions.length],
                  ["pending", t.teacher.subFilterPending, pendingToGradeCount],
                  ["missing", t.loop7.filterMissing, missingCount],
                  ["returned", t.loop7.filterReturned, returnedCount],
                  ["graded", t.teacher.subFilterGraded, gradedCount],
                  ["late", t.teacher.subFilterLate, lateCount],
                ] as const
              ).map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSubFilter(key)}
                  className={`rounded-lg py-1 text-center transition tabular-nums ${
                    subFilter === key
                      ? "bg-[var(--surface-card)] text-[var(--role-soft-ink)] shadow-2xs"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {label} ({count})
                </button>
              ))}
            </div>

            {missingCount > 0 && (
              <button
                type="button"
                disabled={remindingMissing}
                onClick={() => void handleRemindMissing()}
                className="mb-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 transition hover:bg-amber-100 disabled:opacity-50"
              >
                <BellRing className="h-3.5 w-3.5" />
                <span>
                  {remindingMissing
                    ? t.loop7.remindingMissing
                    : `${t.loop7.remindMissingBtn} (${missingCount})`}
                </span>
              </button>
            )}

            {/* Quiz Answer Release & Bulk Objective Regrade Actions */}
            {activeAssignment && (
              <div className="mb-2.5 space-y-2">
                {/* 作业统一放分策略与批量发布 */}
                {activeAssignment.gradeReleasePolicy === "manual" && (() => {
                  const draftGradedCount = submissions.filter(
                    (s) => s.status === "graded" && s.gradeReleaseStatus === "draft",
                  ).length;
                  const releasedGradedCount = submissions.filter(
                    (s) => s.status === "graded" && s.gradeReleaseStatus !== "draft",
                  ).length;
                  return (
                    <div
                      className="space-y-1.5 rounded-xl border border-amber-300/60 bg-amber-50/70 p-2.5 text-xs dark:border-amber-500/30 dark:bg-amber-500/10"
                      data-testid="manual-grade-release-bar"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-amber-900 dark:text-amber-200">
                          手动统一放分模式
                        </span>
                        <span className="tabular-nums text-xs text-amber-800 dark:text-amber-300">
                          草稿待发布 {draftGradedCount} / 已发布 {releasedGradedCount}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={releasingGrades}
                        onClick={() => void handleReleaseGrades()}
                        data-testid="batch-release-grades-btn"
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-700 disabled:opacity-60"
                      >
                        <Send className="h-3.5 w-3.5" />
                        <span>
                          {releasingGrades
                            ? "正在统一放分..."
                            : draftGradedCount > 0
                              ? `统一发布成绩（${draftGradedCount} 份待发布）`
                              : "确认已统一放分"}
                        </span>
                      </button>
                    </div>
                  );
                })()}

                {activeAssignment.answerReleasePolicy === "manual" && (
                  <button
                    type="button"
                    disabled={releasingAnswers || Boolean(activeAssignment.answersReleasedAt)}
                    onClick={() => void handleReleaseAnswers()}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-primary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] disabled:opacity-60"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    <span>
                      {activeAssignment.answersReleasedAt
                        ? locale === "en"
                          ? "Answers Released"
                          : "标准答案已公布"
                        : releasingAnswers
                          ? locale === "en"
                            ? "Releasing..."
                            : "正在公布答案..."
                          : locale === "en"
                            ? "Release Answers Now"
                            : "手动公布标准答案"}
                    </span>
                  </button>
                )}

                {Boolean(activeAssignment.questions?.some((q) => Boolean(q.answerKey?.trim()))) && (
                  <button
                    type="button"
                    disabled={loadingRegradePreview || executingRegrade}
                    onClick={() => void handlePreviewRegrade()}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-primary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] disabled:opacity-60"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>
                      {loadingRegradePreview
                        ? locale === "en"
                          ? "Calculating..."
                          : "正在计算重算影响..."
                        : locale === "en"
                          ? "Preview Objective Regrade"
                          : "客观题一键重算预览"}
                    </span>
                  </button>
                )}

                {regradePreview && regradePreview.assignmentId === activeAssignment.id && (
                  <div className="space-y-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2.5 text-xs">
                    <div className="flex items-center justify-between font-semibold text-[var(--ink-primary)]">
                      <span>{locale === "en" ? "Regrade Preview" : "批量重算预览"}</span>
                      <span className="tabular-nums text-xs text-[var(--role-soft-ink)]">
                        {locale === "en"
                          ? `${regradePreview.affectedCount}/${regradePreview.totalSubmissions} affected`
                          : `影响 ${regradePreview.affectedCount}/${regradePreview.totalSubmissions} 人`}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--ink-secondary)] tabular-nums">
                      {locale === "en"
                        ? `Avg score delta: ${regradePreview.averageDelta >= 0 ? "+" : ""}${regradePreview.averageDelta}. Subjective scores & comments are preserved.`
                        : `平均分变化：${regradePreview.averageDelta >= 0 ? "+" : ""}${regradePreview.averageDelta} 分（严格保留主观题评分与评语）。`}
                    </p>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={executingRegrade || regradePreview.totalSubmissions === 0}
                        onClick={() => void handleExecuteRegrade()}
                        className="flex-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                      >
                        {executingRegrade
                          ? locale === "en"
                            ? "Regrading..."
                            : "正在重算..."
                          : locale === "en"
                            ? "Confirm Regrade"
                            : "确认批量重算"}
                      </button>
                      <button
                        type="button"
                        disabled={executingRegrade}
                        onClick={() => setRegradePreview(null)}
                        className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                      >
                        {locale === "en" ? "Cancel" : "取消"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Search */}
            <div className="relative mb-2.5">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <input
                type="text"
                value={subSearch}
                onChange={(e) => setSubSearch(e.target.value)}
                placeholder={t.teacher.subSearchPlaceholder}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] py-1.5 pl-8 pr-3 text-xs focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>

            {/* Queue List */}
            {loadingSubs ? (
              <CardListSkeleton count={4} />
            ) : filteredSubmissions.length === 0 ? (
              <p className="py-10 text-center text-xs text-[var(--ink-muted)]">{t.teacher.subEmptyList}</p>
            ) : (
              <div className="max-h-[560px] flex-1 space-y-1.5 overflow-y-auto pr-0.5">
                {filteredSubmissions.map((sub) => {
                  const isActive = activeSubmission?.id === sub.id;
                  const dirty = hasUnsavedDraft(sub);
                  const isPendingVirtual = isUnsubmittedSubmission(sub);
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => setSelectedSubId(sub.id)}
                      className={`w-full rounded-xl border p-2.5 text-left transition ${
                        isActive
                          ? "border-[var(--role-primary)] bg-[var(--role-soft)]/80 ring-1 ring-[var(--role-border)]"
                          : "border-[var(--surface-border-subtle)] bg-[var(--surface-muted)]/50 hover:border-[var(--surface-border-focus)] hover:bg-[var(--surface-card)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-[var(--ink-primary)]">
                          {pick(sub.studentName, sub.studentNameEn)}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {sub.timedOut && (
                            <span
                              title={sub.timeoutReason || undefined}
                              className="rounded-md bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800"
                            >
                              {locale === "en" ? "Timed Out" : "超时"}
                            </span>
                          )}
                          {(sub.isLate || sub.status === "late") && sub.status === "graded" && (
                            <span className="rounded-md bg-rose-100 px-1.5 py-0.5 text-xs font-semibold text-rose-700">
                              {t.assignmentPolicy.lateBadge}
                            </span>
                          )}
                          {sub.status === "graded" && sub.score !== null ? (
                            <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-xs font-bold text-emerald-700 tabular-nums">
                              {sub.score}/{activeAssignment.maxScore}
                            </span>
                          ) : sub.status === "late" ? (
                            <span className="rounded-md bg-rose-100 px-1.5 py-0.5 text-xs font-semibold text-rose-700">
                              {t.common.submissionLate}
                            </span>
                          ) : isPendingVirtual ? (
                            <span className="rounded-md bg-[var(--surface-hover)] px-1.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                              {t.common.submissionPending}
                            </span>
                          ) : (
                            <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">
                              {t.common.submissionSubmitted}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 text-xs text-[var(--ink-muted)]">
                        <span className="truncate">
                          {sub.attachmentKey ? "📎 " : ""}
                          {sub.submittedAt
                            ? formatLocalDate(sub.submittedAt, locale)
                            : t.common.submissionPending}
                        </span>
                        {dirty && (
                          <span className="rounded bg-[var(--role-soft)] px-1.5 py-0.5 font-semibold text-[var(--role-soft-ink)]">
                            {t.teacher.subUnsavedDraftBadge}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            <p className="mt-2.5 border-t border-[var(--surface-border-subtle)] pt-2 text-xs text-[var(--ink-muted)]">
              {t.teacher.subShortcutHint}
            </p>
          </aside>

          {/* Right Pane: Immersive Grading Inspector (Independently Scrollable + Sticky Bottom Action Bar) */}
          <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xs lg:col-span-8">
            {!activeSubmission ? (
              <div className="flex min-h-[360px] flex-1 items-center justify-center p-5 text-sm text-[var(--ink-muted)]">
                {t.teacher.subEmptyList}
              </div>
            ) : (
              (() => {
                const sub = activeSubmission;
                const isVirtualPending = isUnsubmittedSubmission(sub);
                const aiSug = aiSuggestions[sub.id];
                const rubricMap = draftRubricScores[sub.id] ?? {};
                return (
                  <div className="flex min-h-0 flex-1 flex-col">
                    <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4">
                    {/* Student Header + One-Click AI Grade */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ll-border)] pb-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="font-serif text-base font-bold text-[var(--ink-primary)]">
                            {pick(sub.studentName, sub.studentNameEn)}
                          </h4>
                          {(sub.status === "late" || sub.isLate) && (
                            <Stamp tone="red">
                              {t.assignmentPolicy.lateBadge}
                            </Stamp>
                          )}
                          {sub.latePenaltyApplied !== undefined && sub.latePenaltyApplied > 0 && (
                            <Stamp tone="amber" className="tabular-nums">
                              {t.assignmentPolicy.latePenaltyBadge.replace(
                                "{percent}",
                                String(sub.latePenaltyApplied),
                              )}
                            </Stamp>
                          )}
                          {sub.status === "graded" && (
                            <Stamp tone="green">
                              {t.common.submissionGraded}
                            </Stamp>
                          )}
                          {sub.status === "graded" && sub.gradeReleaseStatus === "draft" && (
                            <Stamp
                              tone="amber"
                              data-testid="submission-draft-release-badge"
                            >
                              草稿待发布
                            </Stamp>
                          )}
                          {sub.status === "graded" && sub.gradeReleaseStatus === "released" && activeAssignment.gradeReleasePolicy === "manual" && (
                            <Stamp tone="blue">
                              已放分
                            </Stamp>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-[var(--ink-muted)] tabular-nums">
                          {sub.submittedAt
                            ? formatLocalDate(sub.submittedAt, locale)
                            : t.common.submissionPending}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        {gradeNotice && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {gradeNotice}
                          </span>
                        )}
                        {!isVirtualPending && sub.status === "graded" && (
                          <button
                            type="button"
                            disabled={togglingSubReleaseId === sub.id}
                            onClick={() => void handleToggleSubmissionRelease(sub)}
                            data-testid="toggle-single-release-btn"
                            className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                              sub.gradeReleaseStatus === "draft"
                                ? "border-amber-400 bg-amber-50 text-amber-800 hover:bg-amber-100"
                                : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                            }`}
                          >
                            {sub.gradeReleaseStatus === "draft" ? (
                              <>
                                <Eye className="h-3.5 w-3.5" />
                                <span>立即放分</span>
                              </>
                            ) : (
                              <>
                                <EyeOff className="h-3.5 w-3.5" />
                                <span>重新隐藏</span>
                              </>
                            )}
                          </button>
                        )}
                        {!isVirtualPending && (
                          <button
                            type="button"
                            disabled={aiGradingSubId === sub.id}
                            onClick={() => void handleOneClickAIGrade(sub)}
                            className="ll-pressable inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[var(--role-primary)] to-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:opacity-95 disabled:opacity-50"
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
                    </div>

                    {/* Split-Screen Looseleaf Desk: Left = Student Answer Paper Sheet, Right = Red-Pen Grading Card */}
                    <div
                      className={
                        !isVirtualPending || Boolean(aiSug)
                          ? "grid gap-4 xl:grid-cols-12"
                          : "space-y-3.5"
                      }
                    >
                    <div className={!isVirtualPending || Boolean(aiSug) ? "space-y-3.5 xl:col-span-7" : "space-y-3.5"}>
                    <Paper variant="ruled" punchedMargin className="space-y-3.5 p-4">

                    {/* Mixed Quiz Objective Auto-Grading Retention Banner */}
                    {sub.autoObjectiveSummary && sub.autoObjectiveSummary.totalObjective > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900">
                        <div className="flex items-center gap-2">
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                          <span>
                            {locale === "zh-CN"
                              ? `客观题已自动判分：得 ${sub.autoObjectiveSummary.earned}/${sub.autoObjectiveSummary.possible} 分（对 ${sub.autoObjectiveSummary.correctCount}/${sub.autoObjectiveSummary.totalObjective} 题）${
                                  !sub.autoObjectiveSummary.allObjective
                                    ? "，主观题待人工复核批改"
                                    : ""
                                }`
                              : `Objective auto-graded: ${sub.autoObjectiveSummary.earned}/${sub.autoObjectiveSummary.possible} pts (${sub.autoObjectiveSummary.correctCount}/${sub.autoObjectiveSummary.totalObjective} correct)`}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Student Written Answer */}
                    <div className="rounded-xl border border-[var(--surface-border-subtle)] bg-[var(--surface-muted)]/70 p-3.5">
                      <p className="mb-1 text-xs font-semibold text-[var(--ink-muted)]">
                        {t.teacher.subStudentAnswerLabel}
                      </p>
                      {sub.content ? (
                        <div className="text-sm leading-relaxed text-[var(--ink-primary)]">
                          <RichContentRenderer content={sub.content} />
                        </div>
                      ) : (
                        <p className="text-sm italic text-[var(--ink-muted)]">
                          {t.teacher.subNoContent}
                        </p>
                      )}
                    </div>

                    {/* 不可变历史提交版本与前后对比 */}
                    {!isVirtualPending &&
                      ((sub.versionCount ?? 0) > 0 || (sub.revisionCount ?? 0) > 0) && (
                        <SubmissionVersionComparePanel
                          submissionId={sub.id}
                          versionCount={sub.versionCount ?? sub.revisionCount ?? 0}
                          maxScore={activeAssignment.maxScore}
                          mode="teacher"
                          current={{
                            content: sub.content,
                            attachmentKey: sub.attachmentKey,
                            score: sub.score,
                            feedback: sub.feedback,
                            submittedAt: sub.submittedAt,
                            rubricScores: sub.rubricScores,
                            revisionCount: sub.revisionCount,
                            gradeReleaseStatus: sub.gradeReleaseStatus,
                          }}
                        />
                      )}

                    {/* Structured Quiz Question-by-Question Inspection */}
                    {(activeAssignment.questions?.length ?? 0) > 0 && (
                      <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/50 p-3.5">
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-bold text-[var(--ink-primary)]">
                            {t.teacher.subQuizAnswersTitle}
                          </p>
                          <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-0.5 text-xs">
                            <button
                              type="button"
                              onClick={() => setSymbolicMode("isEqual")}
                              className={`rounded-md px-2 py-0.5 font-semibold transition ${
                                symbolicMode === "isEqual"
                                  ? "bg-[var(--role-primary)] text-white"
                                  : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                              }`}
                            >
                              {locale === "en" ? "Math Equal (isEqual)" : "数学等价"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setSymbolicMode("isSame")}
                              className={`rounded-md px-2 py-0.5 font-semibold transition ${
                                symbolicMode === "isSame"
                                  ? "bg-[var(--role-primary)] text-white"
                                  : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                              }`}
                            >
                              {locale === "en" ? "Exact Form (isSame)" : "严格化简"}
                            </button>
                          </div>
                        </div>
                        <div className="space-y-2">
                          {(activeAssignment.questions ?? []).map((q, idx) => {
                            const ans = sub.quizAnswers?.find((a) => a.questionId === q.id);
                            const symKey = `${sub.id}:${q.id}:${symbolicMode}`;
                            const symRes = symbolicResults[symKey];
                            return (
                              <div
                                key={q.id}
                                className="rounded-lg border border-[var(--surface-border-subtle)] bg-[var(--surface-card)] p-3 text-xs"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="flex min-w-0 items-start gap-1.5 font-semibold text-[var(--ink-primary)]">
                                    <span className="shrink-0">Q{idx + 1}.</span>
                                    <RichContentRenderer content={q.prompt} compact />
                                  </div>
                                  <div className="flex shrink-0 items-center gap-1.5">
                                    {!isVirtualPending && (
                                      <input
                                        type="number"
                                        min={0}
                                        max={q.points || 100}
                                        step="0.5"
                                        value={draftQuestionScores[sub.id]?.[q.id]?.score ?? ""}
                                        onChange={(e) =>
                                          updateDraftQuestionScore(sub.id, q.id, {
                                            score: e.target.value,
                                          })
                                        }
                                        placeholder="分"
                                        title={locale === "zh-CN" ? "本题得分" : "Question score"}
                                        className="w-14 rounded border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-right text-xs font-bold text-[var(--role-soft-ink)] tabular-nums focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                                      />
                                    )}
                                    <span className="shrink-0 rounded bg-[var(--role-soft)] px-1.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] tabular-nums">
                                      /{q.points} {t.teacher.asgPointsUnit}
                                    </span>
                                  </div>
                                </div>
                                <div className="mt-1.5 rounded-md bg-[var(--surface-muted)] px-2.5 py-1.5 text-[var(--ink-primary)]">
                                  <span className="font-semibold text-[var(--ink-muted)]">
                                    {t.teacher.subStudentAnswerLabel}:{" "}
                                  </span>
                                  {ans?.answer ? (
                                    <RichContentRenderer content={ans.answer} compact />
                                  ) : (
                                    <span className="italic text-[var(--ink-muted)]">
                                      {t.teacher.subNoContent}
                                    </span>
                                  )}
                                </div>
                                {q.answerKey && (
                                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-700">
                                    <div className="flex items-center gap-1">
                                      <span className="font-semibold">
                                        {t.teacher.subReferenceAnswerLabel}:
                                      </span>
                                      <RichContentRenderer content={q.answerKey} compact />
                                    </div>
                                    {ans?.answer && (
                                      <div className="flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          disabled={symRes?.checking}
                                          onClick={async () => {
                                            setSymbolicResults((prev) => ({
                                              ...prev,
                                              [symKey]: { equivalent: false, checking: true },
                                            }));
                                            try {
                                              const res = await evaluateSymbolicEquivalence(
                                                ans.answer,
                                                q.answerKey!,
                                                symbolicMode,
                                              );
                                              setSymbolicResults((prev) => ({
                                                ...prev,
                                                [symKey]: {
                                                  equivalent: res.matched,
                                                  checking: false,
                                                },
                                              }));
                                            } catch (err) {
                                              setSymbolicResults((prev) => ({
                                                ...prev,
                                                [symKey]: {
                                                  equivalent: false,
                                                  checking: false,
                                                  error:
                                                    err instanceof Error ? err.message : "Error",
                                                },
                                              }));
                                            }
                                          }}
                                          className="inline-flex items-center gap-1 rounded-md border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)] disabled:opacity-50"
                                        >
                                          <Sigma className="h-3 w-3" />
                                          {symRes?.checking
                                            ? locale === "en"
                                              ? "Checking..."
                                              : "判题中..."
                                            : locale === "en"
                                              ? "Symbolic Check"
                                              : "符号等价校验"}
                                        </button>
                                        {symRes && !symRes.checking && (
                                          <span
                                            className={`rounded-md px-1.5 py-0.5 text-xs font-bold ${
                                              symRes.equivalent
                                                ? "bg-emerald-100 text-emerald-700"
                                                : "bg-rose-100 text-rose-700"
                                            }`}
                                          >
                                            {symRes.equivalent
                                              ? locale === "en"
                                                ? "Equivalent ✓"
                                                : "符号等价 ✓"
                                              : locale === "en"
                                                ? "Not Equivalent ✗"
                                                : "不等价 ✗"}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Student Attachment Preview & Download */}
                    {sub.attachmentKey && (
                      <div className="rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/40 p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-[var(--ink-primary)]">
                            {isImageKey(sub.attachmentKey) ? (
                              <ImageIcon className="h-4 w-4 shrink-0 text-[var(--role-soft-ink)]" />
                            ) : (
                              <Paperclip className="h-4 w-4 shrink-0 text-[var(--role-soft-ink)]" />
                            )}
                            <span className="shrink-0">{t.teacher.subStudentAttachmentLabel}:</span>
                            <span className="truncate font-normal text-[var(--ink-secondary)]">
                              {sub.attachmentKey.split("/").pop()}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            {isInlinePreviewableKey(sub.attachmentKey) && (
                              <a
                                href={buildStorageDownloadUrl(sub.attachmentKey, "inline")}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                              >
                                <ExternalLink className="h-3 w-3" />
                                <span>{t.teacher.subPreviewInlineBtn}</span>
                              </a>
                            )}
                            <a
                              href={buildStorageDownloadUrl(sub.attachmentKey, "attachment")}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                            >
                              <Download className="h-3 w-3" />
                              <span>{t.teacher.subDownloadAttachmentBtn}</span>
                            </a>
                          </div>
                        </div>
                        {isImageKey(sub.attachmentKey) && (
                          <button
                            type="button"
                            onClick={() =>
                              setLightboxUrl(buildStorageDownloadUrl(sub.attachmentKey!, "inline"))
                            }
                            className="mt-2.5 block overflow-hidden rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)]"
                          >
                            <img
                              src={buildStorageDownloadUrl(sub.attachmentKey, "inline")}
                              alt={sub.attachmentKey.split("/").pop() ?? "attachment"}
                              className="max-h-48 w-auto object-contain"
                            />
                          </button>
                        )}
                      </div>
                    )}

                    </Paper>
                    </div>

                    {(!isVirtualPending || Boolean(aiSug)) && (
                    <div className="space-y-3.5 xl:col-span-5">
                    <StickyNote
                      color="pink"
                      title={locale === "zh-CN" ? "红笔批改卡" : "Red-Pen Grading Sheet"}
                      className="space-y-3.5"
                    >

                    {/* AI Grade Suggestion Side-by-Side Comparison Card (Non-Destructive) */}
                    {aiSug && (
                      <div className="space-y-3 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/60 p-4 text-xs">
                        {(aiSug.usedFallback || aiSug.degraded) && (
                          <div data-testid="ai-grade-fallback-banner">
                            <AIFallbackBanner
                              usedFallback={aiSug.usedFallback}
                              degraded={aiSug.degraded}
                              reason={
                                aiSug.degradeReason ||
                                (locale === "zh-CN"
                                  ? "当前为 AI 降级参考模板（模型服务不可用或输出未通过结构校验），请勿直接作为最终评分，建议结合学生作答人工核对。"
                                  : "AI fallback template (provider unavailable or output failed schema validation). Please review the student's submission manually before adopting.")
                              }
                              provider={aiSug.provider}
                              model={aiSug.model}
                              canConfigure
                              onOpenConfig={handleOpenGlobalAIModal}
                            />
                          </div>
                        )}
                        {aiGenDegradation?.degraded && (
                          <AIFallbackBanner
                            degraded={aiGenDegradation.degraded}
                            reason={aiGenDegradation.reason}
                            provider={aiGenDegradation.provider}
                            model={aiGenDegradation.model}
                            canConfigure
                            onOpenConfig={handleOpenGlobalAIModal}
                          />
                        )}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-bold text-[var(--role-soft-ink)]">
                            <Sparkles className="h-3.5 w-3.5 text-[var(--role-soft-ink)]" />
                            {locale === "zh-CN"
                              ? "当前草稿 vs AI 建议对比（不自动覆盖您的草稿）"
                              : "Current Draft vs AI Suggestion (Non-Destructive)"}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleAdoptAIGradeAll(sub, aiSug)}
                              className="rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)]"
                            >
                              {locale === "zh-CN" ? "采纳全部" : "Adopt All"}
                            </button>
                            {aiSug.rubricScores && aiSug.rubricScores.length > 0 && (
                              <button
                                type="button"
                                onClick={() => handleAdoptAIRubricOnly(sub, aiSug)}
                                className="rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                              >
                                {locale === "zh-CN" ? "仅采纳 Rubric 维度分" : "Rubric Only"}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleAppendAIFeedback(sub, aiSug.feedback)}
                              className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                            >
                              {locale === "zh-CN" ? "仅追加评语" : "Append Feedback"}
                            </button>
                          </div>
                        </div>

                        <div className="grid gap-2.5 sm:grid-cols-2">
                          <div className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-2.5">
                            <div className="text-xs font-semibold uppercase text-[var(--ink-muted)]">
                              {locale === "zh-CN" ? "当前教师草稿" : "Current Teacher Draft"}
                            </div>
                            <div className="mt-1 text-sm font-bold text-[var(--ink-primary)] tabular-nums">
                              {draftScores[sub.id] ? `${draftScores[sub.id]} / ${activeAssignment.maxScore}` : (locale === "zh-CN" ? "未打分" : "Not scored")}
                            </div>
                            <p className="mt-1 line-clamp-2 text-xs text-[var(--ink-muted)]">
                              {draftFeedbacks[sub.id]?.trim() || (locale === "zh-CN" ? "暂无评语草稿" : "No feedback draft")}
                            </p>
                          </div>
                          <div className="rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] p-2.5">
                            <div className="text-xs font-semibold uppercase text-[var(--role-soft-ink)]">
                              {locale === "zh-CN" ? "AI 建议" : "AI Suggestion"}
                            </div>
                            <div className="mt-1 text-sm font-bold text-[var(--role-soft-ink)] tabular-nums">
                              {aiSug.suggestedScore} / {activeAssignment.maxScore}
                            </div>
                            <p className="mt-1 line-clamp-2 text-xs text-[var(--ink-secondary)]">
                              {aiSug.feedback}
                            </p>
                          </div>
                        </div>

                        {/* Per-Criterion Rubric Diff */}
                        {aiSug.rubricScores && aiSug.rubricScores.length > 0 && (
                          <div className="space-y-1.5 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] p-2.5">
                            <div className="text-xs font-semibold text-[var(--ink-secondary)]">
                              {locale === "zh-CN" ? "Rubric 分项建议（可逐项采纳）" : "Per-Criterion Rubric Suggestions"}
                            </div>
                            {aiSug.rubricScores.map((rs) => {
                              const curVal = draftRubricScores[sub.id]?.[rs.criterion] ?? "-";
                              return (
                                <div
                                  key={rs.criterion}
                                  className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-border-subtle)] pt-1.5 text-xs"
                                >
                                  <div className="min-w-0 flex-1">
                                    <span className="font-medium text-[var(--ink-primary)]">{rs.criterion}</span>
                                    {rs.comment && (
                                      <span className="ml-1.5 text-[var(--ink-muted)]">({rs.comment})</span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <span className="text-[var(--ink-muted)] tabular-nums">
                                      {locale === "zh-CN" ? "草稿" : "Draft"}: {curVal} →{" "}
                                      <strong className="text-[var(--role-soft-ink)]">
                                        {rs.score}/{rs.maxPoints}
                                      </strong>
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleAdoptSingleAIRubric(sub, rs.criterion, rs.score)
                                      }
                                      className="rounded border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                                    >
                                      {locale === "zh-CN" ? "采纳" : "Use"}
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {aiSug.strengths.length > 0 && (
                          <p className="text-[var(--ink-secondary)]">
                            <span className="font-semibold text-emerald-700">
                              {t.teacher.subStrengthsLabel}:{" "}
                            </span>
                            {aiSug.strengths.join(" · ")}
                          </p>
                        )}
                        {aiSug.weaknesses.length > 0 && (
                          <p className="text-[var(--ink-secondary)]">
                            <span className="font-semibold text-amber-700">
                              {t.teacher.subWeaknessesLabel}:{" "}
                            </span>
                            {aiSug.weaknesses.join(" · ")}
                          </p>
                        )}
                        {aiSug.knowledgeGaps.length > 0 && (
                          <p className="text-[var(--ink-secondary)]">
                            <span className="font-semibold text-rose-700">
                              {t.teacher.subKnowledgeGapsLabel}:{" "}
                            </span>
                            {aiSug.knowledgeGaps.join(" · ")}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Per-Criterion Rubric Scoring */}
                    {!isVirtualPending && (activeAssignment.rubric?.length ?? 0) > 0 && (
                      <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3.5">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <p className="text-xs font-bold text-[var(--ink-primary)]">
                            {t.teacher.subRubricGradingTitle}
                          </p>
                          <span className="text-xs text-[var(--role-soft-ink)]">
                            {t.teacher.subRubricAutoSumHint}
                          </span>
                        </div>
                        <div className="space-y-2">
                          {(activeAssignment.rubric ?? []).map((r, idx) => (
                            <div
                              key={`${r.criterion}-${idx}`}
                              className="space-y-2 rounded-lg bg-[var(--surface-card)] px-3 py-2 text-xs shadow-2xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <p className="font-semibold text-[var(--ink-primary)]">{r.criterion}</p>
                                  {r.description && (
                                    <p className="text-xs text-[var(--ink-muted)]">{r.description}</p>
                                  )}
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="number"
                                    min={0}
                                    max={r.maxPoints}
                                    step="0.5"
                                    value={rubricMap[r.criterion] ?? ""}
                                    onChange={(e) => {
                                      const nextMap = {
                                        ...rubricMap,
                                        [r.criterion]: e.target.value,
                                      };
                                      setDraftRubricScores((prev) => ({
                                        ...prev,
                                        [sub.id]: nextMap,
                                      }));
                                      // Auto-sum into draftScores
                                      const sum = (activeAssignment.rubric ?? []).reduce(
                                        (acc, item) => {
                                          const v = Number(nextMap[item.criterion]);
                                          return acc + (Number.isFinite(v) ? v : 0);
                                        },
                                        0,
                                      );
                                      setDraftScores((prev) => ({
                                        ...prev,
                                        [sub.id]: String(sum),
                                      }));
                                    }}
                                    className="w-16 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-right text-xs font-semibold tabular-nums focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                                  />
                                  <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                                    / {r.maxPoints}
                                  </span>
                                </div>
                              </div>
                              {Array.isArray(r.levels) && r.levels.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 pt-1">
                                  {r.levels.map((lvl, lIdx) => {
                                    const currentVal = Number(rubricMap[r.criterion]);
                                    const isSelected =
                                      rubricMap[r.criterion] !== undefined &&
                                      rubricMap[r.criterion] !== "" &&
                                      currentVal === lvl.points;
                                    return (
                                      <button
                                        key={lIdx}
                                        type="button"
                                        title={lvl.description || `${lvl.label} (${lvl.points}分)`}
                                        onClick={() => {
                                          const nextMap = {
                                            ...rubricMap,
                                            [r.criterion]: String(lvl.points),
                                          };
                                          setDraftRubricScores((prev) => ({
                                            ...prev,
                                            [sub.id]: nextMap,
                                          }));
                                          const sum = (activeAssignment.rubric ?? []).reduce(
                                            (acc, item) => {
                                              const v = Number(nextMap[item.criterion]);
                                              return acc + (Number.isFinite(v) ? v : 0);
                                            },
                                            0,
                                          );
                                          setDraftScores((prev) => ({
                                            ...prev,
                                            [sub.id]: String(sum),
                                          }));
                                        }}
                                        className={`rounded-lg border px-2 py-1 text-left text-xs transition ${
                                          isSelected
                                            ? "border-[var(--role-primary)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
                                            : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:text-[var(--ink-primary)]"
                                        }`}
                                      >
                                        <span>{lvl.label}</span>
                                        <span className="ml-1 tabular-nums opacity-80">
                                          {lvl.points}分
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Score & Feedback Inputs */}
                    {!isVirtualPending && (
                      <div className="space-y-3 rounded-xl border border-[var(--ll-border)] bg-[var(--surface-card)] p-3.5">
                        <div className="space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="text-xs font-semibold text-[var(--ink-secondary)]">
                              {t.teacher.subScoreLabel} (/{activeAssignment.maxScore})
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={activeAssignment.maxScore}
                              step="0.5"
                              value={draftScores[sub.id] ?? ""}
                              onChange={(e) =>
                                setDraftScores((prev) => ({ ...prev, [sub.id]: e.target.value }))
                              }
                              className="w-28 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-right text-base font-bold text-[var(--role-soft-ink)] tabular-nums focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                            />
                          </div>
                          <div>
                            <div className="mb-1 flex flex-wrap items-center justify-between gap-1.5">
                              <label className="text-xs font-semibold text-[var(--ink-secondary)]">
                                {t.teacher.subFeedbackLabel}
                              </label>
                              <button
                                type="button"
                                onClick={() => setCommentBankOpen(true)}
                                className="inline-flex items-center gap-1 rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                              >
                                <Settings2 className="h-3 w-3" />
                                <span>{locale === "zh-CN" ? "管理评语库" : "Comment Bank"}</span>
                              </button>
                            </div>
                            {/* Quick Comment Tag Bar (Cloud Templates + Built-in Defaults) */}
                            <div className="mb-1.5 flex flex-wrap gap-1">
                              {[
                                ...commentTemplates.map((ct) => ct.content),
                                ...(locale === "zh-CN"
                                  ? DEFAULT_QUICK_COMMENTS_ZH
                                  : DEFAULT_QUICK_COMMENTS_EN),
                              ]
                                .filter((v, idx, arr) => arr.indexOf(v) === idx)
                                .slice(0, 8)
                                .map((tag, idx) => (
                                  <button
                                    key={idx}
                                    type="button"
                                    onClick={() => handleInsertQuickComment(sub.id, tag)}
                                    className="inline-flex items-center gap-1 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-xs font-medium text-[var(--role-soft-ink)] hover:opacity-90"
                                  >
                                    <MessageSquarePlus className="h-2.5 w-2.5" />
                                    <span className="max-w-[180px] truncate">{tag}</span>
                                  </button>
                                ))}
                            </div>
                            <InlineAIPolishTextarea
                              rows={3}
                              value={draftFeedbacks[sub.id] ?? ""}
                              onValueChange={(nextValue) =>
                                setDraftFeedbacks((prev) => ({
                                  ...prev,
                                  [sub.id]: nextValue,
                                }))
                              }
                              aiSettings={aiSettings}
                              role="teacher"
                              polishScenario="grading_feedback"
                              contextHint={locale === "en" ? "Assignment Grading Feedback" : "作业批改评语"}
                              testId="grading-feedback-polish"
                              placeholder={t.teacher.subFeedbackPlaceholder}
                              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs leading-relaxed text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    </StickyNote>
                    </div>
                    )}
                    </div>
                    </div>

                    {/* Sticky Bottom Action Bar with Restrained Keyboard Shortcut Micro-Hints */}
                    {!isVirtualPending && (
                      <div
                        data-testid="grading-sticky-action-bar"
                        className="sticky bottom-0 z-10 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-border)] bg-[var(--surface-card)]/95 px-3.5 py-2 backdrop-blur-xs"
                      >
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setReturnTargetSub(sub);
                              setReturnReasonInput(sub.returnReason ?? "");
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-1.5 text-xs font-semibold text-[var(--tone-warning-ink)] transition hover:opacity-90"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>{t.loop7.returnForRevisionBtn}</span>
                          </button>
                          <span
                            data-testid="grading-shortcut-hints"
                            className="hidden items-center gap-1 text-xs text-[var(--ink-muted)] sm:inline-flex"
                          >
                            <kbd className="rounded border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-xs text-[var(--ink-secondary)]">
                              J/K
                            </kbd>
                            <span className="hidden xl:inline">{locale === "zh-CN" ? "切换" : "Nav"}</span>
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={
                              savingGradeSubId === sub.id || !(draftScores[sub.id] ?? "").trim()
                            }
                            onClick={() => void handleConfirmGrade(sub, false)}
                            className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                          >
                            {savingGradeSubId === sub.id
                              ? t.common.saving
                              : t.teacher.subConfirmGradeBtn}
                          </button>
                          <button
                            type="button"
                            disabled={
                              savingGradeSubId === sub.id || !(draftScores[sub.id] ?? "").trim()
                            }
                            onClick={() => void handleConfirmGrade(sub, true)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>
                              {savingGradeSubId === sub.id
                                ? t.common.saving
                                : t.teacher.subSaveAndNextBtn}
                            </span>
                            <kbd className="hidden rounded bg-black/20 px-1 py-0.5 font-mono text-xs font-medium text-white/95 md:inline">
                              ⌘/Ctrl+Enter
                            </kbd>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()
            )}
          </section>
        </div>
          )}
        </div>
      )}

      {/* Slide-Over Drawer: Create / Edit Assignment with Visual Questions & Rubric Editor */}
      <Dialog
        open={drawerOpen}
        onClose={() => void handleRequestCloseDrawer()}
        variant="drawer"
        labelledBy={drawerTitleId}
        panelClassName="w-full max-w-2xl bg-[var(--surface-elevated)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--surface-border)] px-5 py-4">
          <div className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-[var(--role-soft-ink)]" />
            <h3 id={drawerTitleId} className="text-base font-bold text-[var(--ink-primary)]">
              {editingId ? t.teacher.asgEditTitle : t.teacher.asgCreateTitle}
            </h3>
          </div>
          <button
            type="button"
            onClick={() => void handleRequestCloseDrawer()}
            aria-label={t.common.closeDialog}
            className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

            <div className="flex-1 overflow-y-auto p-5">
              {assignmentDraftGuard.pendingDraft && (
                <div className="mb-4">
                  <DraftRecoveryBanner
                    savedAt={assignmentDraftGuard.pendingDraft.savedAt}
                    onRestore={assignmentDraftGuard.restorePendingDraft}
                    onDiscard={() => {
                      assignmentDraftGuard.discardPendingDraft();
                      toast.info(t.draftGuard.discardedToast);
                    }}
                    testIdPrefix="assignment-drawer-draft"
                  />
                </div>
              )}
              {/* Exam Import & AI Auto-Split Bar */}
              <div
                data-testid="asg-exam-import-box"
                className="mb-4 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-[var(--ink-primary)]">
                      {t.teacher.asgExamImportTitle}
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                      {t.teacher.asgExamImportSubtitle}
                    </p>
                  </div>
                  <input
                    ref={examFileInputRef}
                    type="file"
                    accept=".pdf,.docx,.png,.jpg,.jpeg,.webp,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const picked = e.target.files?.[0] ?? null;
                      void handleExamFileSelected(picked);
                    }}
                  />
                  <button
                    type="button"
                    data-testid="asg-exam-import-btn"
                    disabled={importingExam}
                    onClick={() => examFileInputRef.current?.click()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>
                      {importingExam ? t.teacher.asgExamImportingBtn : t.teacher.asgExamImportBtn}
                    </span>
                  </button>
                </div>

                {examPreview && (
                  <div
                    data-testid="asg-exam-preview-panel"
                    className="mt-3 space-y-2.5 rounded-xl border border-[var(--role-border)] bg-[var(--surface-card)] p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--ink-primary)]">
                        {t.teacher.asgExamPreviewTitle} ({examPreview.questions.length})
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setExamPreview(null)}
                          className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        >
                          {t.teacher.asgExamDiscardBtn}
                        </button>
                        <button
                          type="button"
                          data-testid="asg-exam-apply-btn"
                          onClick={handleApplyExamPreview}
                          className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          <span>{t.teacher.asgExamApplyBtn}</span>
                        </button>
                      </div>
                    </div>

                    {examPreview.warnings && examPreview.warnings.length > 0 && (
                      <div className="rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-1.5 text-xs text-[var(--tone-warning-ink)]">
                        {examPreview.warnings.join(" ")}
                      </div>
                    )}

                    <input
                      type="text"
                      value={examPreview.titleZh}
                      onChange={(e) =>
                        setExamPreview((prev) =>
                          prev ? { ...prev, titleZh: e.target.value, titleEn: e.target.value } : prev,
                        )
                      }
                      className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />

                    <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
                      {examPreview.questions.map((q, idx) => (
                        <div
                          key={q.id || idx}
                          className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-2"
                        >
                          <div className="mb-1 flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[var(--role-soft-ink)]">
                              #{idx + 1} · {q.type}
                            </span>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="number"
                                min={1}
                                max={100}
                                value={q.points}
                                onChange={(e) => {
                                  const nextPts = Math.max(1, Number(e.target.value) || 5);
                                  setExamPreview((prev) => {
                                    if (!prev) return prev;
                                    const nextQs = prev.questions.map((item, i) =>
                                      i === idx ? { ...item, points: nextPts } : item,
                                    );
                                    const total = nextQs.reduce((acc, item) => acc + item.points, 0);
                                    return { ...prev, questions: nextQs, maxScore: total };
                                  });
                                }}
                                className="w-14 rounded border border-[var(--surface-border)] bg-[var(--surface-input)] px-1.5 py-0.5 text-xs font-semibold tabular-nums text-[var(--ink-primary)]"
                              />
                              <button
                                type="button"
                                aria-label={locale === "en" ? "Delete question" : "删除该题"}
                                onClick={() =>
                                  setExamPreview((prev) => {
                                    if (!prev) return prev;
                                    const nextQs = prev.questions.filter((_, i) => i !== idx);
                                    const total = nextQs.reduce((acc, item) => acc + item.points, 0);
                                    return { ...prev, questions: nextQs, maxScore: total || prev.maxScore };
                                  })
                                }
                                className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--tone-danger-ink)]"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                          <textarea
                            rows={2}
                            value={q.prompt}
                            onChange={(e) => {
                              const nextPrompt = e.target.value;
                              setExamPreview((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      questions: prev.questions.map((item, i) =>
                                        i === idx ? { ...item, prompt: nextPrompt } : item,
                                      ),
                                    }
                                  : prev,
                              );
                            }}
                            className="w-full rounded border border-[var(--surface-border)] bg-[var(--surface-input)] px-2 py-1 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* AI Question & Rubric Generator Bar */}
              <div className="mb-4 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/60 p-3.5">
                <label className="mb-1.5 block text-xs font-semibold text-[var(--role-soft-ink)]">
                  {t.teacher.asgAiTopicLabel}
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={aiTopic}
                    onChange={(e) => setAiTopic(e.target.value)}
                    placeholder={t.teacher.lpTopicPlaceholder}
                    className="min-w-[160px] flex-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-input)] px-3 py-1.5 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                  />
                  <div className="flex items-center gap-1">
                    <span className="text-xs font-medium text-[var(--role-soft-ink)]">
                      {t.teacher.asgQuestionCountLabel}
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={aiQuestionCount}
                      onChange={(e) =>
                        setAiQuestionCount(Math.max(1, Math.min(10, Number(e.target.value) || 3)))
                      }
                      className="w-14 rounded-lg border border-[var(--role-border)] bg-[var(--surface-input)] px-2 py-1.5 text-xs font-semibold tabular-nums"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={generatingAI || (!aiTopic.trim() && !hasAnyTitle)}
                    onClick={() => void handleGenerateQuestionsAI()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>
                      {generatingAI ? t.teacher.asgAiGeneratingBtn : t.teacher.asgAiGenerateBtn}
                    </span>
                  </button>
                </div>
              </div>

              <form
                id="assignment-drawer-form"
                onSubmit={(e) => void handleSaveAssignment(e, "published")}
                className="space-y-4"
              >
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
                      const formattedTopic = chapter.code ? `${chapter.code} ${chTitle}` : chTitle;
                      if (
                        !aiTopic.trim() ||
                        aiTopic.trim() === autoFilledAiTopicRef.current.trim()
                      ) {
                        setAiTopic(formattedTopic);
                        autoFilledAiTopicRef.current = formattedTopic;
                      }
                      if (chapter.keyPoints.length > 0) {
                        setKnowledgePointsText(chapter.keyPoints.join(", "));
                      }
                    }
                  }}
                />

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                    {t.textbooks.knowledgePointsLabel}
                  </label>
                  <input
                    type="text"
                    value={knowledgePointsText}
                    onChange={(e) => setKnowledgePointsText(e.target.value)}
                    placeholder={t.textbooks.knowledgePointsPlaceholder}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.teacher.asgTypeLabel}
                    </label>
                    <select
                      value={assignmentType}
                      onChange={(e) => setAssignmentType(e.target.value as AssignmentCategory)}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm"
                    >
                      <option value="homework">{locale === "zh-CN" ? "日常作业" : "Homework"}</option>
                      <option value="quiz">{locale === "zh-CN" ? "随堂小测" : "Quiz"}</option>
                      <option value="midterm">{locale === "zh-CN" ? "期中测验" : "Midterm"}</option>
                      <option value="final">{locale === "zh-CN" ? "期末考试" : "Final"}</option>
                      <option value="participation">{locale === "zh-CN" ? "平时表现" : "Participation"}</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.teacher.asgMaxScoreLabel}
                    </label>
                    <input
                      type="number"
                      min={10}
                      max={500}
                      value={maxScore}
                      onChange={(e) => setMaxScore(Number(e.target.value) || 100)}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm tabular-nums"
                    />
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.teacher.asgTitleLabel}
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowBilingualFields((prev) => !prev)}
                      className="text-xs font-semibold text-[var(--role-soft-ink)] hover:underline"
                    >
                      {t.teacher.asgBilingualToggle}
                    </button>
                  </div>
                  {showBilingualFields ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--ink-muted)]">
                          {t.teacher.asgTitleZhLabel}
                        </label>
                        <input
                          type="text"
                          value={titleZh}
                          onChange={(e) => setTitleZh(e.target.value)}
                          placeholder={t.teacher.asgTitlePlaceholder}
                          className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--ink-muted)]">
                          {t.teacher.asgTitleEnLabel}
                        </label>
                        <input
                          type="text"
                          value={titleEn}
                          onChange={(e) => setTitleEn(e.target.value)}
                          placeholder={t.teacher.asgTitlePlaceholder}
                          className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                        />
                      </div>
                    </div>
                  ) : (
                    <input
                      type="text"
                      required
                      value={activeTitle}
                      onChange={(e) => {
                        if (locale === "en") setTitleEn(e.target.value);
                        else setTitleZh(e.target.value);
                      }}
                      placeholder={t.teacher.asgTitlePlaceholder}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                    {t.teacher.asgInstructionsLabel}
                  </label>
                  {showBilingualFields ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--ink-muted)]">
                          {t.teacher.asgDescZhLabel}
                        </label>
                        <textarea
                          rows={3}
                          value={descriptionZh}
                          onChange={(e) => setDescriptionZh(e.target.value)}
                          placeholder={t.teacher.asgInstructionsPlaceholder}
                          className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--ink-muted)]">
                          {t.teacher.asgDescEnLabel}
                        </label>
                        <textarea
                          rows={3}
                          value={descriptionEn}
                          onChange={(e) => setDescriptionEn(e.target.value)}
                          placeholder={t.teacher.asgInstructionsPlaceholder}
                          className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                        />
                      </div>
                    </div>
                  ) : (
                    <textarea
                      rows={3}
                      value={activeDescription}
                      onChange={(e) => {
                        if (locale === "en") setDescriptionEn(e.target.value);
                        else setDescriptionZh(e.target.value);
                      }}
                      placeholder={t.teacher.asgInstructionsPlaceholder}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.teacher.asgDueDateLabel}
                    </label>
                    <input
                      type="datetime-local"
                      value={dueDateTime}
                      onChange={(e) => setDueDateTime(e.target.value)}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      <span className="text-xs text-[var(--ink-muted)]">
                        {t.assignmentPolicy.deadlinePresetsLabel}:
                      </span>
                      {(
                        [
                          ["tonight2130", t.assignmentPolicy.presetTonight2130],
                          ["tomorrow2000", t.assignmentPolicy.presetTomorrow2000],
                          ["weekend2000", t.assignmentPolicy.presetWeekend2000],
                        ] as const
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setDueDateTime(getDeadlinePresetValue(key))}
                          className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-1.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {t.loop7.publishAtLabel}
                    </label>
                    <input
                      type="datetime-local"
                      value={publishAtInput}
                      onChange={(e) => setPublishAtInput(e.target.value)}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                    <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{t.loop7.publishAtHint}</p>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                      {locale === "en" ? "Time Limit (min)" : "限时测验（分钟）"}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={300}
                      placeholder={locale === "en" ? "Optional" : "留空表示不限时"}
                      value={timeLimitMinutesInput}
                      onChange={(e) => setTimeLimitMinutesInput(e.target.value)}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm tabular-nums focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                  </div>
                </div>

                {/* Audience Targeting (Whole Class / Study Groups / Specific Students) */}
                <div className="space-y-2.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--ink-secondary)]">
                      {t.assignmentPolicy.targetingLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() => setStudyGroupsDrawerOpen(true)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      <Users className="h-3 w-3" />
                      <span>{t.assignmentPolicy.manageStudyGroupsBtn}</span>
                    </button>
                  </div>

                  {lockedTargetStudent ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-800">
                      <span className="font-medium">
                        {t.assignmentPolicy.targetingLockedBanner.replace(
                          "{name}",
                          lockedTargetStudent.name,
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => setLockedTargetStudent(null)}
                        className="rounded-md border border-sky-300 bg-[var(--surface-card)] px-2 py-0.5 text-xs font-semibold text-sky-700 hover:bg-sky-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                      >
                        {t.assignmentPolicy.targetingUnlockBtn}
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            ["all", t.assignmentPolicy.targetingAll],
                            ["groups", t.assignmentPolicy.targetingGroups],
                            ["students", t.assignmentPolicy.targetingStudents],
                          ] as const
                        ).map(([mode, label]) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => {
                              setTargetMode(mode);
                              setTargetSelectionError(null);
                              setLayerAutoMatchBanner(null);
                            }}
                            className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                              targetMode === mode
                                ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      {layerAutoMatchBanner && (
                        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800">
                          {layerAutoMatchBanner}
                        </div>
                      )}

                      {targetMode === "groups" && (
                        <div className="space-y-1.5">
                          {studyGroups.length === 0 ? (
                            <p className="text-xs text-[var(--ink-muted)]">
                              {t.assignmentPolicy.targetingNoGroupsHint}
                            </p>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {studyGroups.map((grp) => {
                                const checked = selectedTargetGroupIds.includes(grp.id);
                                return (
                                  <button
                                    key={grp.id}
                                    type="button"
                                    onClick={() => {
                                      setTargetSelectionError(null);
                                      setSelectedTargetGroupIds((prev) =>
                                        prev.includes(grp.id)
                                          ? prev.filter((id) => id !== grp.id)
                                          : [...prev, grp.id],
                                      );
                                    }}
                                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                                      checked
                                        ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                        : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                                    }`}
                                  >
                                    <span>{grp.name}</span>
                                    <span className="text-xs opacity-75 tabular-nums">
                                      ({grp.studentIds.length})
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      {targetMode === "students" && (
                        <div className="space-y-1.5">
                          <div className="text-xs text-[var(--ink-muted)] tabular-nums">
                            {t.assignmentPolicy.targetingSelectedCount.replace(
                              "{count}",
                              String(selectedTargetStudentIds.length),
                            )}
                          </div>
                          <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-2">
                            {classStudents.length === 0 ? (
                              <span className="text-xs text-[var(--ink-muted)]">
                                {t.assignmentPolicy.groupEmptyMembers}
                              </span>
                            ) : (
                              classStudents.map((stu) => {
                                const checked = selectedTargetStudentIds.includes(stu.studentId);
                                return (
                                  <button
                                    key={stu.studentId}
                                    type="button"
                                    onClick={() => {
                                      setTargetSelectionError(null);
                                      setSelectedTargetStudentIds((prev) =>
                                        prev.includes(stu.studentId)
                                          ? prev.filter((id) => id !== stu.studentId)
                                          : [...prev, stu.studentId],
                                      );
                                    }}
                                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                                      checked
                                        ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                        : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                                    }`}
                                  >
                                    {pick(stu.displayName, stu.displayNameEn)}
                                  </button>
                                );
                              })
                            )}
                          </div>
                        </div>
                      )}
                      {targetSelectionError && (
                        <p
                          role="alert"
                          className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700"
                        >
                          {targetSelectionError}
                        </p>
                      )}
                    </>
                  )}
                </div>

                {/* Late Submission Policy & Auto-Remind Before Deadline */}
                <div className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3 sm:grid-cols-2">
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                      {t.assignmentPolicy.latePolicyLabel}
                    </label>
                    <select
                      value={latePolicy}
                      onChange={(e) => setLatePolicy(e.target.value as AssignmentLatePolicy)}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 text-xs font-medium focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    >
                      <option value="allow">{t.assignmentPolicy.latePolicyAllow}</option>
                      <option value="block">{t.assignmentPolicy.latePolicyBlock}</option>
                      <option value="window">{t.assignmentPolicy.latePolicyWindow}</option>
                      <option value="deduct">{t.assignmentPolicy.latePolicyDeduct}</option>
                    </select>
                    {latePolicy === "window" && (
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                          {t.assignmentPolicy.lateWindowMinutesLabel}
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={43200}
                          value={lateWindowMinutes}
                          onChange={(e) => setLateWindowMinutes(Number(e.target.value) || 60)}
                          className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs tabular-nums focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                        />
                      </div>
                    )}
                    {latePolicy === "deduct" && (
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                          {t.assignmentPolicy.lateDeductPercentLabel}
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          value={lateDeductPercent}
                          onChange={(e) => setLateDeductPercent(Number(e.target.value) || 10)}
                          className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs tabular-nums focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                        />
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                      {t.assignmentPolicy.autoRemindLabel}
                    </label>
                    <select
                      value={autoRemindBeforeMinutes}
                      onChange={(e) => setAutoRemindBeforeMinutes(e.target.value)}
                      className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 text-xs font-medium focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    >
                      <option value="">{t.assignmentPolicy.autoRemindOff}</option>
                      <option value="60">{t.assignmentPolicy.autoRemind1h}</option>
                      <option value="120">{t.assignmentPolicy.autoRemind2h}</option>
                      <option value="360">{t.assignmentPolicy.autoRemind6h}</option>
                      <option value="1440">{t.assignmentPolicy.autoRemind24h}</option>
                    </select>
                  </div>
                </div>

                {/* Quiz Anti-Cheat & Scoring Policy */}
                <div className="space-y-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3">
                  <div className="text-xs font-semibold text-[var(--ink-primary)]">
                    {locale === "en"
                      ? "Quiz Anti-Cheat & Objective Scoring Policy"
                      : "测验防作弊与客观题计分策略"}
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                        成绩放分策略
                      </label>
                      <select
                        value={gradeReleasePolicy}
                        onChange={(e) =>
                          setGradeReleasePolicy(e.target.value as GradeReleasePolicy)
                        }
                        data-testid="grade-release-policy-select"
                        className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-primary)]"
                      >
                        <option value="immediate">批改后立即放分（默认）</option>
                        <option value="manual">手动统一放分（先存草稿）</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                        {locale === "en" ? "Answer Release Policy" : "答案公布策略"}
                      </label>
                      <select
                        value={answerReleasePolicy}
                        onChange={(e) =>
                          setAnswerReleasePolicy(e.target.value as AnswerReleasePolicy)
                        }
                        className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-primary)]"
                      >
                        <option value="immediate">
                          {locale === "en" ? "Immediately after grading" : "批改后立即公布"}
                        </option>
                        <option value="after_due">
                          {locale === "en" ? "After due date" : "截止时间后统一公布"}
                        </option>
                        <option value="manual">
                          {locale === "en" ? "Manual teacher release" : "教师手动公布"}
                        </option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                        {locale === "en" ? "Multi-Select Scoring" : "多选题计分模式"}
                      </label>
                      <select
                        value={multiSelectScoring}
                        onChange={(e) =>
                          setMultiSelectScoring(e.target.value as MultiSelectScoringMode)
                        }
                        className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-primary)]"
                      >
                        <option value="all_or_nothing">
                          {locale === "en" ? "All or nothing" : "全对得分（漏选 0 分）"}
                        </option>
                        <option value="half_for_partial">
                          {locale === "en" ? "Half credit for partial" : "漏选得一半（错选 0 分）"}
                        </option>
                        <option value="proportional">
                          {locale === "en" ? "Proportional to correct" : "按命中比例计分"}
                        </option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                        {locale === "en" ? "Time Limit Grace (sec)" : "限时提交宽限（秒）"}
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={600}
                        value={timeLimitGraceSeconds}
                        onChange={(e) =>
                          setTimeLimitGraceSeconds(
                            Math.max(0, Math.min(600, Number(e.target.value) || 0)),
                          )
                        }
                        className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] tabular-nums"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 pt-0.5 text-xs text-[var(--ink-primary)]">
                    <label className="inline-flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={shuffleQuestions}
                        onChange={(e) => setShuffleQuestions(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-[var(--surface-border)] accent-[var(--role-primary)]"
                      />
                      <span>
                        {locale === "en"
                          ? "Shuffle question order per student"
                          : "按学生确定性乱序展示题目"}
                      </span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={shuffleOptions}
                        onChange={(e) => setShuffleOptions(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-[var(--surface-border)] accent-[var(--role-primary)]"
                      />
                      <span>
                        {locale === "en"
                          ? "Shuffle choice options per student"
                          : "按学生确定性乱序展示选项"}
                      </span>
                    </label>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                    {t.teacher.asgAttachmentLabel}
                  </label>
                  <select
                    value={attachmentKey}
                    onChange={(e) => setAttachmentKey(e.target.value)}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm"
                  >
                    <option value="">{t.teacher.asgNoAttachment}</option>
                    {materials.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.filename}
                      </option>
                    ))}
                  </select>
                </div>

                {!editingId && targetMode === "all" && classes.length > 1 && (
                  <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3">
                    <p className="text-xs font-semibold text-[var(--ink-secondary)]">
                      {t.loop7.multiClassLabel}
                    </p>
                    <p className="text-xs text-[var(--ink-muted)]">{t.loop7.multiClassHint}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {classes
                        .filter((c) => c.id !== selectedClassId)
                        .map((cls) => {
                          const checked = targetClassIds.includes(cls.id);
                          return (
                            <label
                              key={cls.id}
                              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition ${
                                checked
                                  ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                  : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)]"
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setTargetClassIds((prev) =>
                                    e.target.checked
                                      ? [...prev, cls.id]
                                      : prev.filter((id) => id !== cls.id),
                                  )
                                }
                                className="h-3.5 w-3.5 rounded border-[var(--surface-border)] text-[var(--role-soft-ink)]"
                              />
                              <span>{pick(cls.className, cls.classNameEn)}</span>
                            </label>
                          );
                        })}
                    </div>
                  </div>
                )}

                {/* Visual Questions Editor */}
                <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3.5">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-bold text-[var(--ink-primary)]">
                      {t.teacher.asgQuestionsTitle} ({questions.length})
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setQuestionBankOpen(true)}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                      >
                        <Database className="h-3 w-3" />
                        <span>{locale === "zh-CN" ? "从题库选题" : "Pick from Bank"}</span>
                      </button>
                      {questions.length > 0 && (
                        <button
                          type="button"
                          disabled={collectingToBank}
                          onClick={() => void handleCollectQuestionsToBank()}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
                        >
                          <Layers className="h-3 w-3" />
                          <span>
                            {collectingToBank
                              ? t.common.saving
                              : locale === "zh-CN"
                                ? "存入校本题库"
                                : "Save to Bank"}
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setQuestions((prev) => [
                            ...prev,
                            {
                              id: `q-${Date.now()}-${prev.length + 1}`,
                              type: "short-answer",
                              prompt: "",
                              points: 10,
                              answerKey: "",
                            },
                          ])
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2 py-1 text-xs font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                      >
                        <Plus className="h-3 w-3" />
                        <span>{t.teacher.asgAddQuestionBtn}</span>
                      </button>
                    </div>
                  </div>
                  <div className="space-y-2">
                    {questions.map((q, idx) => (
                      <div
                        key={q.id}
                        className="space-y-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-[var(--role-soft-ink)]">Q{idx + 1}</span>
                            <select
                              value={q.type}
                              onChange={(e) => {
                                const nextType = e.target.value as AssignmentQuestion["type"];
                                setQuestions((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          type: nextType,
                                          options:
                                            nextType === "multiple-choice"
                                              ? item.options && item.options.length > 0
                                                ? item.options
                                                : ["选项 A", "选项 B", "选项 C", "选项 D"]
                                              : undefined,
                                        }
                                      : item,
                                  ),
                                );
                              }}
                              className="rounded border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)]"
                            >
                              <option value="short-answer">
                                {locale === "en" ? "Short Answer" : "简答题"}
                              </option>
                              <option value="multiple-choice">
                                {locale === "en" ? "Multiple Choice" : "选择题"}
                              </option>
                              <option value="problem-solving">
                                {locale === "en" ? "Problem Solving" : "解答题"}
                              </option>
                            </select>
                            {q.type === "multiple-choice" && (
                              <label className="inline-flex items-center gap-1 text-xs text-[var(--ink-secondary)]">
                                <input
                                  type="checkbox"
                                  checked={Boolean(q.allowMultiple)}
                                  onChange={(e) =>
                                    setQuestions((prev) =>
                                      prev.map((item, i) =>
                                        i === idx
                                          ? { ...item, allowMultiple: e.target.checked }
                                          : item,
                                      ),
                                    )
                                  }
                                />
                                {locale === "en" ? "Multi" : "多选"}
                              </label>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <label className="text-xs text-[var(--ink-muted)]">
                              {t.teacher.asgQuestionPointsLabel}
                            </label>
                            <input
                              type="number"
                              min={1}
                              max={200}
                              value={q.points}
                              onChange={(e) =>
                                setQuestions((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? { ...item, points: Math.max(1, Number(e.target.value) || 5) }
                                      : item,
                                  ),
                                )
                              }
                              className="w-16 rounded border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-semibold tabular-nums"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setQuestions((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="rounded p-1 text-[var(--ink-muted)] hover:bg-rose-50 hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        <textarea
                          rows={2}
                          value={q.prompt}
                          onChange={(e) =>
                            setQuestions((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, prompt: e.target.value } : item,
                              ),
                            )
                          }
                          placeholder={t.teacher.asgQuestionPromptPlaceholder}
                          className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-xs focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                        />
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              const isSameTarget =
                                activeFormulaTarget?.idx === idx &&
                                activeFormulaTarget.field === "prompt";
                              setActiveFormulaTarget(
                                isSameTarget ? null : { idx, field: "prompt" },
                              );
                              setFormulaDraft("");
                            }}
                            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-semibold transition ${
                              activeFormulaTarget?.idx === idx &&
                              activeFormulaTarget.field === "prompt"
                                ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)]"
                            }`}
                          >
                            <Sigma className="h-3 w-3" />
                            {locale === "en" ? "Formula" : "插入公式"}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setQuestions((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? { ...item, prompt: `${item.prompt}${STEM_SNIPPETS.chem}` }
                                    : item,
                                ),
                              )
                            }
                            className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)]"
                          >
                            + \ce{"{}"}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setQuestions((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? { ...item, prompt: `${item.prompt}${STEM_SNIPPETS.mafs}` }
                                    : item,
                                ),
                              )
                            }
                            className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)]"
                          >
                            + Mafs
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setQuestions((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? { ...item, prompt: `${item.prompt}${STEM_SNIPPETS.jsxgraph}` }
                                    : item,
                                ),
                              )
                            }
                            className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)]"
                          >
                            + JSXGraph
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setQuestions((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? { ...item, prompt: `${item.prompt}${STEM_SNIPPETS.matter}` }
                                    : item,
                                ),
                              )
                            }
                            className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)]"
                          >
                            + Matter
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewQuestionIdx((prev) => (prev === idx ? null : idx))
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)]"
                          >
                            <Eye className="h-3 w-3" />
                            {locale === "en" ? "Preview" : "预览"}
                          </button>
                        </div>
                        {activeFormulaTarget?.idx === idx &&
                          activeFormulaTarget.field === "prompt" && (
                            <LazyMathFormulaInput
                              value={formulaDraft}
                              onChange={setFormulaDraft}
                              onInsert={(wrapped) => {
                                setQuestions((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          prompt: item.prompt
                                            ? `${item.prompt} ${wrapped}`
                                            : wrapped,
                                        }
                                      : item,
                                  ),
                                );
                                setFormulaDraft("");
                              }}
                              compact
                            />
                          )}
                        {previewQuestionIdx === idx && q.prompt.trim() && (
                          <div className="rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)]/40 p-2.5">
                            <RichContentRenderer content={q.prompt} compact />
                          </div>
                        )}
                        {q.type === "multiple-choice" && (
                          <div className="space-y-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)]/40 p-2">
                            {(q.options ?? []).map((opt, optIdx) => {
                              const letter = String.fromCharCode(65 + optIdx);
                              return (
                                <div key={optIdx} className="flex items-center gap-1.5">
                                  <span className="w-5 text-center text-xs font-bold text-[var(--role-soft-ink)]">
                                    {letter}.
                                  </span>
                                  <input
                                    type="text"
                                    value={opt}
                                    onChange={(e) =>
                                      setQuestions((prev) =>
                                        prev.map((item, i) =>
                                          i === idx
                                            ? {
                                                ...item,
                                                options: (item.options ?? []).map((o, oi) =>
                                                  oi === optIdx ? e.target.value : o,
                                                ),
                                              }
                                            : item,
                                        ),
                                      )
                                    }
                                    className="flex-1 rounded border border-[var(--surface-border)] bg-[var(--surface-input)] px-2 py-1 text-xs"
                                  />
                                </div>
                              );
                            })}
                          </div>
                        )}
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={q.answerKey ?? ""}
                            onChange={(e) =>
                              setQuestions((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, answerKey: e.target.value } : item,
                                ),
                              )
                            }
                            placeholder={t.teacher.asgQuestionAnswerKeyPlaceholder}
                            className="flex-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const isSameTarget =
                                activeFormulaTarget?.idx === idx &&
                                activeFormulaTarget.field === "answerKey";
                              setActiveFormulaTarget(
                                isSameTarget ? null : { idx, field: "answerKey" },
                              );
                              setFormulaDraft(q.answerKey ?? "");
                            }}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs font-semibold text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)]"
                            title={locale === "en" ? "Edit reference answer formula" : "用公式编辑器输入标准答案"}
                          >
                            <Sigma className="h-3 w-3" />
                          </button>
                        </div>
                        {activeFormulaTarget?.idx === idx &&
                          activeFormulaTarget.field === "answerKey" && (
                            <LazyMathFormulaInput
                              value={formulaDraft}
                              onChange={(latex) => {
                                setFormulaDraft(latex);
                                setQuestions((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, answerKey: latex } : item,
                                  ),
                                );
                              }}
                              compact
                            />
                          )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Visual Rubric Editor */}
                <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3.5">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <p className="text-xs font-bold text-[var(--ink-primary)]">{t.teacher.asgRubricTitle}</p>
                      {rubric.length > 0 && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                            rubricSum === maxScore
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {t.teacher.asgRubricSumLabel}: {rubricSum}/{maxScore}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setRubricLibraryOpen(true)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                      >
                        <Layers className="h-3 w-3" />
                        <span>从量规库导入</span>
                      </button>
                      {editingId && rubric.length > 0 && (
                        <button
                          type="button"
                          disabled={collectingRubric}
                          onClick={() => void handleCollectRubricTemplate()}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
                        >
                          <BookOpen className="h-3 w-3" />
                          <span>{collectingRubric ? "收藏中..." : "收藏为模板"}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setRubric((prev) => [
                            ...prev,
                            { criterion: "", maxPoints: 20, description: "" },
                          ])
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2 py-1 text-xs font-semibold text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                      >
                        <Plus className="h-3 w-3" />
                        <span>{t.teacher.asgAddRubricBtn}</span>
                      </button>
                    </div>
                  </div>
                  {rubric.length > 0 && rubricSum !== maxScore && (
                    <p className="mb-2 inline-flex items-center gap-1 text-xs font-medium text-amber-700">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {t.teacher.asgRubricMismatchWarn}
                    </p>
                  )}
                  <div className="space-y-2">
                    {rubric.map((r, idx) => (
                      <div
                        key={idx}
                        className="space-y-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-2.5 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={r.criterion}
                            onChange={(e) =>
                              setRubric((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, criterion: e.target.value } : item,
                                ),
                              )
                            }
                            placeholder={t.teacher.asgRubricCriterionPlaceholder}
                            className="min-w-0 flex-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-semibold focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                          />
                          <input
                            type="number"
                            min={1}
                            max={500}
                            value={r.maxPoints}
                            onChange={(e) =>
                              setRubric((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        maxPoints: Math.max(1, Number(e.target.value) || 10),
                                      }
                                    : item,
                                ),
                              )
                            }
                            aria-label={t.teacher.asgRubricPointsLabel}
                            className="w-16 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-xs font-semibold tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={() => setRubric((prev) => prev.filter((_, i) => i !== idx))}
                            className="rounded p-1 text-[var(--ink-muted)] hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <input
                          type="text"
                          value={r.description}
                          onChange={(e) =>
                            setRubric((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, description: e.target.value } : item,
                              ),
                            )
                          }
                          placeholder={t.teacher.asgRubricDescPlaceholder}
                          className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                        />
                        {/* 多档位细则配置 */}
                        <div className="space-y-1 pt-1">
                          <div className="flex items-center justify-between text-xs text-[var(--ink-muted)]">
                            <span>多档位评分细则（可选，批改时一键点选）</span>
                            <div className="flex items-center gap-2">
                              {(!r.levels || r.levels.length === 0) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRubric((prev) =>
                                      prev.map((item, i) =>
                                        i === idx
                                          ? {
                                              ...item,
                                              levels: buildDefaultRubricLevels(item.maxPoints || 10),
                                            }
                                          : item,
                                      ),
                                    )
                                  }
                                  className="text-[var(--role-soft-ink)] hover:underline"
                                >
                                  生成默认四档
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  setRubric((prev) =>
                                    prev.map((item, i) =>
                                      i === idx
                                        ? {
                                            ...item,
                                            levels: [
                                              ...(item.levels ?? []),
                                              { label: "新档位", points: item.maxPoints, description: "" },
                                            ],
                                          }
                                        : item,
                                    ),
                                  )
                                }
                                className="text-[var(--role-soft-ink)] hover:underline"
                              >
                                + 添加档位
                              </button>
                            </div>
                          </div>
                          {(r.levels ?? []).map((lvl, lIdx) => (
                            <div key={lIdx} className="flex flex-wrap items-center gap-1.5">
                              <input
                                type="text"
                                value={lvl.label}
                                onChange={(e) =>
                                  setRubric((prev) =>
                                    prev.map((item, i) =>
                                      i === idx
                                        ? {
                                            ...item,
                                            levels: (item.levels ?? []).map((lv, li) =>
                                              li === lIdx ? { ...lv, label: e.target.value } : lv,
                                            ),
                                          }
                                        : item,
                                    ),
                                  )
                                }
                                placeholder="档位名"
                                className="w-20 rounded border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-xs"
                              />
                              <input
                                type="number"
                                min={0}
                                value={lvl.points}
                                onChange={(e) => {
                                  const pts = Math.max(0, Number(e.target.value) || 0);
                                  setRubric((prev) =>
                                    prev.map((item, i) =>
                                      i === idx
                                        ? {
                                            ...item,
                                            levels: (item.levels ?? []).map((lv, li) =>
                                              li === lIdx ? { ...lv, points: pts } : lv,
                                            ),
                                          }
                                        : item,
                                    ),
                                  );
                                }}
                                className="w-14 rounded border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs tabular-nums"
                              />
                              <input
                                type="text"
                                value={lvl.description}
                                onChange={(e) =>
                                  setRubric((prev) =>
                                    prev.map((item, i) =>
                                      i === idx
                                        ? {
                                            ...item,
                                            levels: (item.levels ?? []).map((lv, li) =>
                                              li === lIdx ? { ...lv, description: e.target.value } : lv,
                                            ),
                                          }
                                        : item,
                                    ),
                                  )
                                }
                                placeholder="档位描述"
                                className="min-w-[120px] flex-1 rounded border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-xs"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setRubric((prev) =>
                                    prev.map((item, i) =>
                                      i === idx
                                        ? {
                                            ...item,
                                            levels: (item.levels ?? []).filter((_, li) => li !== lIdx),
                                          }
                                        : item,
                                    ),
                                  )
                                }
                                className="rounded p-0.5 text-[var(--ink-muted)] hover:text-rose-600"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {asgNotice && (
                  <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" />
                    {asgNotice}
                  </p>
                )}
                {asgError && (
                  <InlineErrorAlert
                    message={asgError}
                    errorCode={asgErrorInfo?.code}
                    requestId={asgErrorInfo?.requestId}
                    dismissLabel={t.common.dismiss}
                    onDismiss={() => {
                      setAsgError(null);
                      setAsgErrorInfo(null);
                    }}
                  />
                )}
              </form>
            </div>

            {/* Sticky Drawer Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-border)] bg-[var(--surface-muted)] px-5 py-3.5">
              <div className="min-w-0">
                {assignmentDraftGuard.draftSavedAt && isAssignmentDrawerDirty && (
                  <p className="text-xs text-[var(--ink-muted)]" data-testid="assignment-drawer-draft-hint">
                    {t.draftGuard.savedAtHint.replace(
                      "{time}",
                      formatLocalDateTime(assignmentDraftGuard.draftSavedAt, locale),
                    )}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleRequestCloseDrawer()}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
              >
                {t.confirm.cancel}
              </button>
              <button
                type="button"
                disabled={savingAsg || !hasAnyTitle || !selectedClassId}
                onClick={() => void handleSaveAssignment(null, "draft")}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
              >
                {t.teacher.asgSaveDraftBtn}
              </button>
              <button
                type="submit"
                form="assignment-drawer-form"
                disabled={savingAsg || !hasAnyTitle || !selectedClassId}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-5 py-2 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{t.teacher.asgPublishBtn}</span>
              </button>
              </div>
            </div>
      </Dialog>

      {/* Image Attachment Lightbox */}
      <Dialog
        open={Boolean(lightboxUrl)}
        onClose={() => setLightboxUrl(null)}
        variant="lightbox"
        ariaLabel={t.common.imagePreviewAlt}
      >
        {lightboxUrl && (
          <div className="relative flex items-center justify-center">
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              aria-label={t.common.closeDialog}
              className="fixed right-5 top-5 rounded-full bg-black/45 p-2 text-white hover:bg-black/60"
            >
              <X className="h-5 w-5" />
            </button>
            <img
              src={lightboxUrl}
              alt={t.common.imagePreviewAlt}
              className="max-h-[88vh] max-w-[92vw] rounded-xl object-contain shadow-2xl"
            />
          </div>
        )}
      </Dialog>

      {/* Loop 7: Clone Assignment Modal */}
      <Dialog
        open={Boolean(cloneSourceAsg)}
        onClose={() => setCloneSourceAsg(null)}
        variant="modal"
        ariaLabel={t.loop7.cloneModalTitle}
        panelClassName="w-full max-w-md rounded-2xl bg-[var(--surface-card)] p-5 shadow-2xl"
      >
        {cloneSourceAsg && (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[var(--ink-primary)]">{t.loop7.cloneModalTitle}</h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  {t.loop7.cloneSelectClasses} ({pick(cloneSourceAsg.titleZh, cloneSourceAsg.titleEn)})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCloneSourceAsg(null)}
                className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-56 space-y-2 overflow-y-auto rounded-xl border border-[var(--surface-border)] p-3">
              {classes
                .filter((cls) => cls.id !== cloneSourceAsg.classId)
                .map((cls) => {
                  const checked = cloneClassIds.includes(cls.id);
                  return (
                    <label
                      key={cls.id}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setCloneClassIds((prev) =>
                            e.target.checked
                              ? [...prev, cls.id]
                              : prev.filter((id) => id !== cls.id),
                          )
                        }
                        className="h-3.5 w-3.5 rounded border-[var(--surface-border)] text-[var(--role-soft-ink)]"
                      />
                      <span className="font-medium text-[var(--ink-primary)]">
                        {pick(cls.className, cls.classNameEn)}
                      </span>
                      <span className="text-xs text-[var(--ink-muted)]">({cls.subject})</span>
                    </label>
                  );
                })}
              {classes.filter((cls) => cls.id !== cloneSourceAsg.classId).length === 0 && (
                <p className="text-xs text-[var(--ink-muted)]">{t.teacher.noClassesYet}</p>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCloneSourceAsg(null)}
                className="rounded-xl border border-[var(--surface-border)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
              >
                {t.confirm.cancel}
              </button>
              <button
                type="button"
                disabled={cloningAsg || cloneClassIds.length === 0}
                onClick={() => void handleCloneSubmit()}
                className="rounded-xl bg-[var(--role-primary)] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
              >
                {cloningAsg ? t.common.loading : t.loop7.cloneConfirmBtn}
              </button>
            </div>
          </div>
        )}
      </Dialog>

      {/* Loop 7: Return Submission for Revision Modal */}
      <Dialog
        open={Boolean(returnTargetSub)}
        onClose={() => setReturnTargetSub(null)}
        variant="modal"
        ariaLabel={t.loop7.returnModalTitle}
        panelClassName="w-full max-w-md rounded-2xl bg-[var(--surface-card)] p-5 shadow-2xl"
      >
        {returnTargetSub && (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[var(--ink-primary)]">{t.loop7.returnModalTitle}</h3>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  {returnTargetSub.studentName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReturnTargetSub(null)}
                className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)]">
                {t.loop7.returnReasonLabel}
              </label>
              <InlineAIPolishTextarea
                rows={4}
                value={returnReasonInput}
                onValueChange={setReturnReasonInput}
                aiSettings={aiSettings}
                role="teacher"
                polishScenario="return_reason"
                contextHint={locale === "en" ? "Assignment Return-for-Revision Reason" : "作业退回重做原因"}
                testId="return-reason-polish"
                placeholder={t.loop7.returnReasonPlaceholder}
                className="mt-1.5 w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] p-2.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReturnTargetSub(null)}
                className="rounded-xl border border-[var(--surface-border)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
              >
                {t.confirm.cancel}
              </button>
              <button
                type="button"
                disabled={returningSub || !returnReasonInput.trim()}
                onClick={() => void handleReturnSubmissionSubmit()}
                className="rounded-xl bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {returningSub ? t.common.loading : t.loop7.returnConfirmBtn}
              </button>
            </div>
          </div>
        )}
      </Dialog>

      <QuestionBankPickerModal
        open={questionBankOpen}
        locale={locale}
        defaultSubject={selectedClass?.subject}
        currentUserId={currentUserId}
        currentUserRole={currentUserRole}
        prefillDraft={questionBankPrefillDraft}
        refreshKey={questionBankRefreshKey}
        prefillBanner={
          asgDraftConsumer.appliedDraft?.formKey === "question_bank_collect" ? (
            <AiPrefillBanner
              appliedDraft={asgDraftConsumer.appliedDraft}
              canUndo={asgDraftConsumer.canUndo}
              onUndo={asgDraftConsumer.undoDraft}
              onDismiss={asgDraftConsumer.dismissBanner}
            />
          ) : null
        }
        onClose={() => setQuestionBankOpen(false)}
        onImportQuestions={(picked) => {
          setQuestions((prev) => [...prev, ...picked]);
          const addedPts = picked.reduce((s, q) => s + (q.points || 0), 0);
          if (questions.length === 0 && addedPts > 0) {
            setMaxScore(addedPts);
          }
          setAsgNotice(
            locale === "zh-CN"
              ? `已从题库导入 ${picked.length} 道题目`
              : `Imported ${picked.length} question(s) from bank`,
          );
        }}
      />

      <CommentBankModal
        open={commentBankOpen}
        locale={locale}
        templates={commentTemplates}
        prefillDraft={commentBankPrefillDraft}
        prefillBanner={
          asgDraftConsumer.appliedDraft?.formKey === "comment_template" ? (
            <AiPrefillBanner
              appliedDraft={asgDraftConsumer.appliedDraft}
              canUndo={asgDraftConsumer.canUndo}
              onUndo={asgDraftConsumer.undoDraft}
              onDismiss={asgDraftConsumer.dismissBanner}
            />
          ) : null
        }
        onClose={() => setCommentBankOpen(false)}
        onTemplatesChange={setCommentTemplates}
      />

      <RubricLibraryModal
        open={rubricLibraryOpen}
        onClose={() => setRubricLibraryOpen(false)}
        defaultSubject={selectedClass?.subject}
        currentUserId={currentUserId}
        isSchoolAdmin={
          currentUserRole === "admin" ||
          currentUserRole === "school_admin" ||
          currentUserRole === "platform_admin"
        }
        onImport={(importedItems, tplTitle) => {
          const normalized = normalizeRubricItems(importedItems);
          setRubric(normalized);
          const total = calculateRubricTotalPoints(normalized);
          if (total > 0) {
            setMaxScore(total);
          }
          setAsgNotice(`已从量规库导入「${tplTitle}」（共 ${normalized.length} 个维度，总分 ${total} 分）`);
          toast.success(`已导入量规模板「${tplTitle}」`);
        }}
      />

      <StudyGroupsDrawer
        open={studyGroupsDrawerOpen}
        classId={selectedClassId}
        className={selectedClass ? pick(selectedClass.className, selectedClass.classNameEn) : ""}
        students={classStudents}
        groups={studyGroups}
        onClose={() => setStudyGroupsDrawerOpen(false)}
        onGroupsChange={setStudyGroups}
      />
    </div>
  );
}
