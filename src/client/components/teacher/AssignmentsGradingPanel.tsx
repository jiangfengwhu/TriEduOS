import {
  AlertTriangle,
  BellRing,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  CopyPlus,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Image as ImageIcon,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Send,
  Sigma,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import type {
  AIGradeSuggestion,
  AssignmentItem,
  AssignmentQuestion,
  AssignmentRubricItem,
  ClientAISettings,
  RubricScoreItem,
  SchoolClassSummary,
  StorageObjectSummary,
  SubmissionItem,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig } from "../../lib/ai-settings";
import {
  buildStorageDownloadUrl,
  cloneAssignment,
  createClassAssignment,
  deleteAssignment,
  generateAssignmentAI,
  gradeSubmission,
  listAssignmentSubmissions,
  listClassAssignments,
  remindMissingSubmissions,
  requestAIGradeSuggestion,
  returnSubmissionForRevision,
  updateAssignment,
} from "../../lib/api";
import { formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { evaluateSymbolicEquivalence } from "../../lib/symbolic-grader";
import { isAbortError } from "../../lib/useAsyncResource";
import { LazyMathFormulaInput } from "../stem/LazyMathFormulaInput";
import { TextbookChapterSelector } from "../textbooks/TextbookChapterSelector";
import type { TextbookPrepLaunchPayload } from "../textbooks/TextbookLibraryPanel";
import { useConfirm } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { CardListSkeleton } from "../ui/Skeleton";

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
  onRefreshDashboard: () => Promise<void>;
  selectedClassId?: string;
  onSelectClassId?: (classId: string) => void;
  initialAssignmentId?: string | null;
  initialStudentId?: string | null;
  onConsumeInitialTarget?: () => void;
  openCreateDrawerSignal?: number;
  launchContext?: TextbookPrepLaunchPayload | null;
  onConsumeLaunchContext?: () => void;
}

type SubmissionFilter = "all" | "pending" | "missing" | "returned" | "graded" | "late";

function defaultDueDateString(daysAhead = 3): string {
  const target = new Date();
  target.setDate(target.getDate() + daysAhead);
  const y = target.getFullYear();
  const m = String(target.getMonth() + 1).padStart(2, "0");
  const d = String(target.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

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
  onRefreshDashboard,
  selectedClassId: controlledClassId,
  onSelectClassId,
  initialAssignmentId,
  initialStudentId,
  onConsumeInitialTarget,
  openCreateDrawerSignal,
  launchContext,
  onConsumeLaunchContext,
}: AssignmentsGradingPanelProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const drawerTitleId = useId();

  const [localClassId, setLocalClassId] = useState<string>(
    controlledClassId || classes[0]?.id || "",
  );
  const selectedClassId =
    controlledClassId && classes.some((c) => c.id === controlledClassId)
      ? controlledClassId
      : localClassId;

  const setSelectedClassId = (nextId: string) => {
    setLocalClassId(nextId);
    onSelectClassId?.(nextId);
  };

  const [assignments, setAssignments] = useState<AssignmentItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyAssignmentId, setBusyAssignmentId] = useState<string | null>(null);

  // Slide-over Drawer for Create / Edit Assignment
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [assignmentType, setAssignmentType] = useState<"homework" | "quiz">("homework");
  const [titleZh, setTitleZh] = useState("");
  const [titleEn, setTitleEn] = useState("");
  const [descriptionZh, setDescriptionZh] = useState("");
  const [descriptionEn, setDescriptionEn] = useState("");
  const [showBilingualFields, setShowBilingualFields] = useState(false);
  const autoFilledAiTopicRef = useRef("");
  const [dueDate, setDueDate] = useState(() => defaultDueDateString(3));
  const [publishAtInput, setPublishAtInput] = useState("");
  const [timeLimitMinutesInput, setTimeLimitMinutesInput] = useState<string>("");
  const [targetClassIds, setTargetClassIds] = useState<string[]>([]);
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
  const [savingAsg, setSavingAsg] = useState(false);
  const [asgNotice, setAsgNotice] = useState<string | null>(null);
  const [asgError, setAsgError] = useState<string | null>(null);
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
    setDueDate(defaultDueDateString(3));
    setPublishAtInput("");
    setTargetClassIds([]);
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
      setLocalClassId(ctxClassId);
      onSelectClassId?.(ctxClassId);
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
          if (sub.aiFeedback) {
            nextAi[sub.id] = sub.aiFeedback;
          }
        }
        setDraftScores(nextScores);
        setDraftFeedbacks(nextFeedbacks);
        setDraftRubricScores(nextRubric);
        setAiSuggestions(nextAi);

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
        return;
      }
      setLoading(true);
      setLoadError(null);
      try {
        const res = await listClassAssignments(clsId, signal);
        if (signal?.aborted) return;
        setAssignments(res.assignments);
        // Auto-select initial target or first published assignment
        if (initialAssignmentId) {
          const target = res.assignments.find((a) => a.id === initialAssignmentId);
          if (target) {
            void handleInspectSubmissions(target, initialStudentId);
            onConsumeInitialTarget?.();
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
        setLoadError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [handleInspectSubmissions, initialAssignmentId, initialStudentId, onConsumeInitialTarget, t],
  );

  useEffect(() => {
    if (!selectedClassId && classes[0]?.id) {
      setLocalClassId(classes[0].id);
    }
  }, [classes, selectedClassId]);

  useEffect(() => {
    if (!selectedClassId) return;
    const controller = new AbortController();
    void loadAssignments(selectedClassId, controller.signal);
    setActionError(null);
    return () => controller.abort();
  }, [selectedClassId, loadAssignments]);

  function startEditAssignment(asg: AssignmentItem) {
    setEditingId(asg.id);
    setAssignmentType(asg.assignmentType ?? "homework");
    setTitleZh(asg.titleZh ?? "");
    setTitleEn(asg.titleEn ?? "");
    setDescriptionZh(asg.descriptionZh ?? "");
    setDescriptionEn(asg.descriptionEn ?? "");
    setShowBilingualFields(false);
    autoFilledAiTopicRef.current = "";
    setDueDate(asg.dueAt.slice(0, 10));
    setPublishAtInput(asg.publishAt ? asg.publishAt.slice(0, 16) : "");
    setTargetClassIds([]);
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
    if (!selectedClassId || !hasAnyTitle) return;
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
        ? new Date(publishAtInput.trim()).toISOString()
        : null;
      const parsedTimeLimit =
        timeLimitMinutesInput.trim() && Number(timeLimitMinutesInput) > 0
          ? Math.round(Number(timeLimitMinutesInput))
          : null;
      const commonPayload = {
        assignmentType,
        dueAt: `${dueDate}T12:00:00Z`,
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
        const extraClassIds = targetClassIds.filter((cid) => cid !== selectedClassId);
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
      if (res.remindedStudents === 0 && res.alreadyRemindedCount === 0) {
        setGradeNotice(t.loop7.remindMissingNone);
      } else {
        setGradeNotice(
          t.loop7.remindMissingSuccess
            .replace("{reminded}", String(res.remindedStudents))
            .replace("{skipped}", String(res.alreadyRemindedCount)),
        );
      }
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setRemindingMissing(false);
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
      await loadAssignments(selectedClassId);
      await onRefreshDashboard();
    } catch (err) {
      setActionError(getLocalizedErrorMessage(err, t));
    } finally {
      setBusyAssignmentId(null);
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
      if (subFilter === "late" && sub.status !== "late") return false;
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
        const res = await gradeSubmission(sub.id, {
          score: scoreNum,
          feedback: draftFeedbacks[sub.id] ?? "",
          ...(rubricScoresPayload ? { rubricScores: rubricScoresPayload } : {}),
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
          setDraftScores((prev) => ({ ...prev, [sub.id]: String(suggestion.suggestedScore) }));
          setDraftFeedbacks((prev) => ({ ...prev, [sub.id]: suggestion.feedback }));
        } catch (err) {
          setActionError(getLocalizedErrorMessage(err, t, t.ai.errorMessage));
        } finally {
          completed += 1;
          setBatchAiProgress({ done: completed, total: candidates.length });
        }
      }
    }

    await Promise.all([worker(), worker()]);
    setBatchAiProgress(null);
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
    () => submissions.filter((s) => s.status === "late").length,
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
        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
          {t.common.assignmentPublished}
        </span>
      );
    }
    if (status === "closed") {
      return (
        <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
          {t.common.assignmentClosed}
        </span>
      );
    }
    return (
      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
        {t.common.assignmentDraft}
      </span>
    );
  };

  return (
    <div className="space-y-4">
      {/* Compact Command Bar: Class Selector + Batch AI + New Assignment */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5">
            <ClipboardCheck className="h-4 w-4 text-indigo-600" />
            <select
              value={selectedClassId}
              onChange={(e) => void handleSelectClassWithGuard(e.target.value)}
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 focus:border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
            >
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {pick(cls.className, cls.classNameEn)}
                </option>
              ))}
            </select>
          </div>

          {activeAssignment && pendingToGradeCount > 0 && (
            batchAiProgress ? (
              <div className="inline-flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700">
                <Sparkles className="h-3.5 w-3.5 animate-pulse" />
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
                  className="rounded-md bg-white px-2 py-0.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-50"
                >
                  {t.teacher.subBatchAiCancelBtn}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void handleBatchAiPreGrade()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {t.teacher.subBatchAiBtn} ({pendingToGradeCount})
                </span>
              </button>
            )
          )}

          {activeAssignment && draftableSubmissions.length > 0 && (
            <button
              type="button"
              disabled={batchConfirming}
              onClick={() => void handleBatchConfirmDrafts()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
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
          {batchConfirmFailures.length > 0 && !batchConfirming && (
            <button
              type="button"
              onClick={() => {
                const failedIds = new Set(batchConfirmFailures.map((f) => f.subId));
                const retrySubs = submissions.filter((s) => failedIds.has(s.id));
                void handleBatchConfirmDrafts(retrySubs);
              }}
              className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>
                {t.teacher.batchConfirmRetryFailedBtn} ({batchConfirmFailures.length})
              </span>
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            resetForm();
            setDrawerOpen(true);
          }}
          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-700"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>{t.teacher.asgNewDrawerBtn}</span>
        </button>
      </div>

      {loadError && (
        <InlineErrorAlert
          message={loadError}
          retryLabel={t.common.retry}
          onRetry={() => void loadAssignments(selectedClassId)}
        />
      )}
      {actionError && (
        <InlineErrorAlert
          message={actionError}
          dismissLabel={t.common.dismiss}
          onDismiss={() => setActionError(null)}
        />
      )}

      {/* Horizontal Assignment Strip */}
      <section className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs">
        {loading ? (
          <CardListSkeleton count={2} />
        ) : assignments.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-slate-200 p-4">
            <p className="text-xs text-slate-500">{t.teacher.asgEmptyList}</p>
            <button
              type="button"
              onClick={() => {
                resetForm();
                setDrawerOpen(true);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t.teacher.asgNewDrawerBtn}</span>
            </button>
          </div>
        ) : (
          <div className="flex flex-nowrap gap-2.5 overflow-x-auto pb-1">
            {assignments.map((asg) => {
              const isSelected = activeAssignment?.id === asg.id;
              return (
                <div
                  key={asg.id}
                  onClick={() => void handleSelectAssignmentWithGuard(asg)}
                  className={`group flex min-w-[240px] max-w-[300px] shrink-0 cursor-pointer flex-col justify-between rounded-xl border p-3 transition ${
                    isSelected
                      ? "border-indigo-500 bg-indigo-50/50 ring-1 ring-indigo-500/20"
                      : "border-slate-200 bg-slate-50/50 hover:border-indigo-300 hover:bg-white"
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5">
                        {statusBadge(asg.status)}
                        <span className="rounded bg-indigo-100/80 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                          {asg.assignmentType === "quiz"
                            ? t.teacher.asgTypeQuiz
                            : t.teacher.asgTypeHomework}
                        </span>
                        {asg.isScheduled && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-semibold text-violet-700">
                            <Clock className="h-2.5 w-2.5" />
                            {t.loop7.scheduledBadge}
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
                            className="rounded bg-violet-600 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-violet-700"
                          >
                            {t.loop7.publishNowBtn}
                          </button>
                        )}
                        {asg.status === "draft" && (
                          <button
                            type="button"
                            disabled={busyAssignmentId === asg.id}
                            onClick={() => void handleStatusQuickChange(asg, "published")}
                            className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-700"
                          >
                            {t.teacher.asgPublishBtn}
                          </button>
                        )}
                        {asg.status === "published" && !asg.isScheduled && (
                          <button
                            type="button"
                            disabled={busyAssignmentId === asg.id}
                            onClick={() => void handleStatusQuickChange(asg, "closed")}
                            className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100"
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
                            className="rounded p-1 text-slate-400 hover:bg-white hover:text-indigo-600"
                          >
                            <CopyPlus className="h-3 w-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => startEditAssignment(asg)}
                          title={t.teacher.asgEditTitle}
                          className="rounded p-1 text-slate-400 hover:bg-white hover:text-indigo-600"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteAssignment(asg.id)}
                          title={t.teacher.lpDeleteBtn}
                          className="rounded p-1 text-slate-400 hover:bg-white hover:text-rose-600"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <p className="mt-1.5 truncate text-xs font-bold text-slate-900">
                      {pick(asg.titleZh, asg.titleEn)}
                    </p>
                    {(asg.textbookTitle || asg.chapterTitle) && (
                      <p className="mt-1 flex items-center gap-1 truncate text-[10px] font-medium text-sky-700">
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
                            className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] text-indigo-700"
                          >
                            {kp}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                    <span>{formatLocalDate(asg.dueAt, locale)}</span>
                    <span className="font-semibold text-slate-700">
                      {asg.submittedCount ?? 0}/{asg.totalStudents ?? 0}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Split-Pane Grading Workspace (Left 34% Queue / Right 66% Immersive Inspector) */}
      {activeAssignment && (
        <div className="grid gap-4 lg:grid-cols-12">
          {/* Left Pane: Student Submission Queue */}
          <aside className="flex flex-col rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs lg:col-span-4">
            <div className="mb-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="truncate text-sm font-bold text-slate-900">
                  {pick(activeAssignment.titleZh, activeAssignment.titleEn)}
                </h3>
                <span className="shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 tabular-nums">
                  {gradedCount}/{submissions.length}
                </span>
              </div>
              {(activeAssignment.textbookTitle || activeAssignment.chapterTitle) && (
                <p className="mt-1 inline-flex max-w-full items-center gap-1 rounded-md bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-700">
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
                      className="rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700"
                    >
                      {kp}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Filter Tabs */}
            <div className="mb-2.5 grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1 text-[11px] font-semibold">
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
                      ? "bg-white text-indigo-700 shadow-2xs"
                      : "text-slate-600 hover:text-slate-900"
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

            {/* Search */}
            <div className="relative mb-2.5">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={subSearch}
                onChange={(e) => setSubSearch(e.target.value)}
                placeholder={t.teacher.subSearchPlaceholder}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              />
            </div>

            {/* Queue List */}
            {loadingSubs ? (
              <CardListSkeleton count={4} />
            ) : filteredSubmissions.length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-400">{t.teacher.subEmptyList}</p>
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
                          ? "border-indigo-500 bg-indigo-50/70 ring-1 ring-indigo-500/20"
                          : "border-slate-100 bg-slate-50/50 hover:border-slate-300 hover:bg-white"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-slate-900">
                          {pick(sub.studentName, sub.studentNameEn)}
                        </span>
                        {sub.status === "graded" && sub.score !== null ? (
                          <span className="shrink-0 rounded-md bg-emerald-100 px-1.5 py-0.5 text-[11px] font-bold text-emerald-700 tabular-nums">
                            {sub.score}/{activeAssignment.maxScore}
                          </span>
                        ) : sub.status === "late" ? (
                          <span className="shrink-0 rounded-md bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                            {t.common.submissionLate}
                          </span>
                        ) : isPendingVirtual ? (
                          <span className="shrink-0 rounded-md bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                            {t.common.submissionPending}
                          </span>
                        ) : (
                          <span className="shrink-0 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                            {t.common.submissionSubmitted}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-slate-400">
                        <span className="truncate">
                          {sub.attachmentKey ? "📎 " : ""}
                          {sub.submittedAt
                            ? formatLocalDate(sub.submittedAt, locale)
                            : t.common.submissionPending}
                        </span>
                        {dirty && (
                          <span className="rounded bg-indigo-100 px-1.5 py-0.5 font-semibold text-indigo-700">
                            {t.teacher.subUnsavedDraftBadge}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            <p className="mt-2.5 border-t border-slate-100 pt-2 text-[10px] text-slate-400">
              {t.teacher.subShortcutHint}
            </p>
          </aside>

          {/* Right Pane: Immersive Grading Inspector */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-8">
            {!activeSubmission ? (
              <div className="flex min-h-[360px] items-center justify-center text-sm text-slate-400">
                {t.teacher.subEmptyList}
              </div>
            ) : (
              (() => {
                const sub = activeSubmission;
                const isVirtualPending = isUnsubmittedSubmission(sub);
                const aiSug = aiSuggestions[sub.id];
                const rubricMap = draftRubricScores[sub.id] ?? {};
                return (
                  <div className="space-y-4">
                    {/* Student Header + One-Click AI Grade */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <h4 className="text-base font-bold text-slate-900">
                            {pick(sub.studentName, sub.studentNameEn)}
                          </h4>
                          {sub.status === "late" && (
                            <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                              {t.common.submissionLate}
                            </span>
                          )}
                          {sub.status === "graded" && (
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                              {t.common.submissionGraded}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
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
                        {!isVirtualPending && (
                          <button
                            type="button"
                            disabled={aiGradingSubId === sub.id}
                            onClick={() => void handleOneClickAIGrade(sub)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:opacity-95 disabled:opacity-50"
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

                    {/* Student Written Answer */}
                    <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
                      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                        {t.teacher.subStudentAnswerLabel}
                      </p>
                      <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
                        {sub.content || t.teacher.subNoContent}
                      </p>
                    </div>

                    {/* Structured Quiz Question-by-Question Inspection */}
                    {(activeAssignment.questions?.length ?? 0) > 0 && (
                      <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5">
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-bold text-slate-800">
                            {t.teacher.subQuizAnswersTitle}
                          </p>
                          <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5 text-[10px]">
                            <button
                              type="button"
                              onClick={() => setSymbolicMode("isEqual")}
                              className={`rounded-md px-2 py-0.5 font-semibold transition ${
                                symbolicMode === "isEqual"
                                  ? "bg-indigo-600 text-white"
                                  : "text-slate-600 hover:bg-slate-50"
                              }`}
                            >
                              {locale === "en" ? "Math Equal (isEqual)" : "数学等价 (isEqual)"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setSymbolicMode("isSame")}
                              className={`rounded-md px-2 py-0.5 font-semibold transition ${
                                symbolicMode === "isSame"
                                  ? "bg-indigo-600 text-white"
                                  : "text-slate-600 hover:bg-slate-50"
                              }`}
                            >
                              {locale === "en" ? "Exact Form (isSame)" : "严格化简 (isSame)"}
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
                                className="rounded-lg border border-slate-100 bg-white p-3 text-xs"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="flex min-w-0 items-start gap-1.5 font-semibold text-slate-900">
                                    <span className="shrink-0">Q{idx + 1}.</span>
                                    <RichContentRenderer content={q.prompt} compact />
                                  </div>
                                  <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 tabular-nums">
                                    {q.points} {t.teacher.asgPointsUnit}
                                  </span>
                                </div>
                                <div className="mt-1.5 rounded-md bg-slate-50 px-2.5 py-1.5 text-slate-800">
                                  <span className="font-semibold text-slate-500">
                                    {t.teacher.subStudentAnswerLabel}:{" "}
                                  </span>
                                  {ans?.answer ? (
                                    <RichContentRenderer content={ans.answer} compact />
                                  ) : (
                                    <span className="italic text-slate-400">
                                      {t.teacher.subNoContent}
                                    </span>
                                  )}
                                </div>
                                {q.answerKey && (
                                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-700">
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
                                          className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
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
                                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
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
                      <div className="rounded-xl border border-indigo-100 bg-indigo-50/30 p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-slate-800">
                            {isImageKey(sub.attachmentKey) ? (
                              <ImageIcon className="h-4 w-4 shrink-0 text-indigo-600" />
                            ) : (
                              <Paperclip className="h-4 w-4 shrink-0 text-indigo-600" />
                            )}
                            <span className="shrink-0">{t.teacher.subStudentAttachmentLabel}:</span>
                            <span className="truncate font-normal text-slate-600">
                              {sub.attachmentKey.split("/").pop()}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            {isInlinePreviewableKey(sub.attachmentKey) && (
                              <a
                                href={buildStorageDownloadUrl(sub.attachmentKey, "inline")}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
                              >
                                <ExternalLink className="h-3 w-3" />
                                <span>{t.teacher.subPreviewInlineBtn}</span>
                              </a>
                            )}
                            <a
                              href={buildStorageDownloadUrl(sub.attachmentKey, "attachment")}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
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
                            className="mt-2.5 block overflow-hidden rounded-lg border border-slate-200 bg-white"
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

                    {/* AI Grade Suggestion Card */}
                    {aiSug && (
                      <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3.5 text-xs">
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 font-bold text-indigo-800">
                            <Sparkles className="h-3.5 w-3.5" />
                            {t.teacher.subAiSuggestionBadge}
                          </span>
                          <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[11px] font-bold text-white tabular-nums">
                            {aiSug.suggestedScore}/{activeAssignment.maxScore}
                          </span>
                        </div>
                        {aiSug.strengths.length > 0 && (
                          <p className="text-slate-700">
                            <span className="font-semibold text-emerald-700">
                              {t.teacher.subStrengthsLabel}:{" "}
                            </span>
                            {aiSug.strengths.join(" · ")}
                          </p>
                        )}
                        {aiSug.weaknesses.length > 0 && (
                          <p className="mt-1 text-slate-700">
                            <span className="font-semibold text-amber-700">
                              {t.teacher.subWeaknessesLabel}:{" "}
                            </span>
                            {aiSug.weaknesses.join(" · ")}
                          </p>
                        )}
                        {aiSug.knowledgeGaps.length > 0 && (
                          <p className="mt-1 text-slate-700">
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
                      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <p className="text-xs font-bold text-slate-800">
                            {t.teacher.subRubricGradingTitle}
                          </p>
                          <span className="text-[11px] text-indigo-600">
                            {t.teacher.subRubricAutoSumHint}
                          </span>
                        </div>
                        <div className="space-y-2">
                          {(activeAssignment.rubric ?? []).map((r, idx) => (
                            <div
                              key={`${r.criterion}-${idx}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-xs shadow-2xs"
                            >
                              <div className="min-w-0 flex-1">
                                <p className="font-semibold text-slate-900">{r.criterion}</p>
                                {r.description && (
                                  <p className="text-[11px] text-slate-500">{r.description}</p>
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
                                  className="w-16 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-right text-xs font-semibold tabular-nums focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                                />
                                <span className="text-[11px] text-slate-500 tabular-nums">
                                  / {r.maxPoints}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Score & Feedback Confirmation Form */}
                    {!isVirtualPending && (
                      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
                        <div className="grid gap-3 sm:grid-cols-4">
                          <div>
                            <label className="mb-1 block text-xs font-semibold text-slate-700">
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
                              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-base font-bold text-indigo-700 tabular-nums focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                            />
                          </div>
                          <div className="sm:col-span-3">
                            <label className="mb-1 block text-xs font-semibold text-slate-700">
                              {t.teacher.subFeedbackLabel}
                            </label>
                            <textarea
                              rows={3}
                              value={draftFeedbacks[sub.id] ?? ""}
                              onChange={(e) =>
                                setDraftFeedbacks((prev) => ({
                                  ...prev,
                                  [sub.id]: e.target.value,
                                }))
                              }
                              placeholder={t.teacher.subFeedbackPlaceholder}
                              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-relaxed focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setReturnTargetSub(sub);
                              setReturnReasonInput(sub.returnReason ?? "");
                            }}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-orange-300 bg-orange-50 px-3.5 py-2 text-xs font-semibold text-orange-800 transition hover:bg-orange-100"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>{t.loop7.returnForRevisionBtn}</span>
                          </button>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={
                                savingGradeSubId === sub.id || !(draftScores[sub.id] ?? "").trim()
                              }
                              onClick={() => void handleConfirmGrade(sub, false)}
                              className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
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
                              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-indigo-700 disabled:opacity-50"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>
                                {savingGradeSubId === sub.id
                                  ? t.common.saving
                                  : t.teacher.subSaveAndNextBtn}
                              </span>
                            </button>
                          </div>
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

      {/* Slide-Over Drawer: Create / Edit Assignment with Visual Questions & Rubric Editor */}
      <Dialog
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        variant="drawer"
        labelledBy={drawerTitleId}
        panelClassName="w-full max-w-2xl bg-[var(--surface-elevated)]"
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-indigo-600" />
            <h3 id={drawerTitleId} className="text-base font-bold text-slate-900">
              {editingId ? t.teacher.asgEditTitle : t.teacher.asgCreateTitle}
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setDrawerOpen(false)}
            aria-label={t.common.closeDialog}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

            <div className="flex-1 overflow-y-auto p-5">
              {/* AI Question & Rubric Generator Bar */}
              <div className="mb-4 rounded-xl border border-indigo-100 bg-indigo-50/50 p-3.5">
                <label className="mb-1.5 block text-xs font-semibold text-indigo-900">
                  {t.teacher.asgAiTopicLabel}
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={aiTopic}
                    onChange={(e) => setAiTopic(e.target.value)}
                    placeholder={t.teacher.lpTopicPlaceholder}
                    className="min-w-[160px] flex-1 rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-xs focus:border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                  />
                  <div className="flex items-center gap-1">
                    <span className="text-[11px] font-medium text-indigo-800">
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
                      className="w-14 rounded-lg border border-indigo-200 bg-white px-2 py-1.5 text-xs font-semibold tabular-nums"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={generatingAI || (!aiTopic.trim() && !hasAnyTitle)}
                    onClick={() => void handleGenerateQuestionsAI()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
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
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    {t.textbooks.knowledgePointsLabel}
                  </label>
                  <input
                    type="text"
                    value={knowledgePointsText}
                    onChange={(e) => setKnowledgePointsText(e.target.value)}
                    placeholder={t.textbooks.knowledgePointsPlaceholder}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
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
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums"
                    />
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-medium text-slate-600">
                      {t.teacher.asgTitleLabel}
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowBilingualFields((prev) => !prev)}
                      className="text-[11px] font-semibold text-indigo-600 hover:underline"
                    >
                      {t.teacher.asgBilingualToggle}
                    </button>
                  </div>
                  {showBilingualFields ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">
                          {t.teacher.asgTitleZhLabel}
                        </label>
                        <input
                          type="text"
                          value={titleZh}
                          onChange={(e) => setTitleZh(e.target.value)}
                          placeholder={t.teacher.asgTitlePlaceholder}
                          className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">
                          {t.teacher.asgTitleEnLabel}
                        </label>
                        <input
                          type="text"
                          value={titleEn}
                          onChange={(e) => setTitleEn(e.target.value)}
                          placeholder={t.teacher.asgTitlePlaceholder}
                          className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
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
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                    />
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    {t.teacher.asgInstructionsLabel}
                  </label>
                  {showBilingualFields ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">
                          {t.teacher.asgDescZhLabel}
                        </label>
                        <textarea
                          rows={3}
                          value={descriptionZh}
                          onChange={(e) => setDescriptionZh(e.target.value)}
                          placeholder={t.teacher.asgInstructionsPlaceholder}
                          className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-500">
                          {t.teacher.asgDescEnLabel}
                        </label>
                        <textarea
                          rows={3}
                          value={descriptionEn}
                          onChange={(e) => setDescriptionEn(e.target.value)}
                          placeholder={t.teacher.asgInstructionsPlaceholder}
                          className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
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
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                    />
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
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
                      {t.loop7.publishAtLabel}
                    </label>
                    <input
                      type="datetime-local"
                      value={publishAtInput}
                      onChange={(e) => setPublishAtInput(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
                    />
                    <p className="mt-0.5 text-[10px] text-slate-400">{t.loop7.publishAtHint}</p>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      {locale === "en" ? "Time Limit (min)" : "限时测验（分钟）"}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={300}
                      placeholder={locale === "en" ? "Optional" : "留空表示不限时"}
                      value={timeLimitMinutesInput}
                      onChange={(e) => setTimeLimitMinutesInput(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums"
                    />
                  </div>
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

                {!editingId && classes.length > 1 && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <p className="text-xs font-semibold text-slate-700">
                      {t.loop7.multiClassLabel}
                    </p>
                    <p className="text-[11px] text-slate-500">{t.loop7.multiClassHint}</p>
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
                                  ? "border-indigo-400 bg-indigo-50 text-indigo-800"
                                  : "border-slate-200 bg-white text-slate-700"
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
                                className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                              />
                              <span>{pick(cls.className, cls.classNameEn)}</span>
                            </label>
                          );
                        })}
                    </div>
                  </div>
                )}

                {/* Visual Questions Editor */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="text-xs font-bold text-slate-800">
                      {t.teacher.asgQuestionsTitle} ({questions.length})
                    </p>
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
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
                    >
                      <Plus className="h-3 w-3" />
                      <span>{t.teacher.asgAddQuestionBtn}</span>
                    </button>
                  </div>
                  <div className="space-y-2">
                    {questions.map((q, idx) => (
                      <div
                        key={q.id}
                        className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-indigo-700">Q{idx + 1}</span>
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
                              className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700"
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
                              <label className="inline-flex items-center gap-1 text-[11px] text-slate-600">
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
                            <label className="text-[11px] text-slate-500">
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
                              className="w-16 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-semibold tabular-nums"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setQuestions((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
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
                          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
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
                            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold transition ${
                              activeFormulaTarget?.idx === idx &&
                              activeFormulaTarget.field === "prompt"
                                ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                                : "border-slate-200 bg-white text-slate-600 hover:border-indigo-200 hover:text-indigo-700"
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
                            className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:border-indigo-200 hover:text-indigo-700"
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
                            className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:border-indigo-200 hover:text-indigo-700"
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
                            className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:border-indigo-200 hover:text-indigo-700"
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
                            className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:border-indigo-200 hover:text-indigo-700"
                          >
                            + Matter
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewQuestionIdx((prev) => (prev === idx ? null : idx))
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:border-indigo-200 hover:text-indigo-700"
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
                          <div className="rounded-lg border border-indigo-100 bg-indigo-50/30 p-2.5">
                            <RichContentRenderer content={q.prompt} compact />
                          </div>
                        )}
                        {q.type === "multiple-choice" && (
                          <div className="space-y-1 rounded-lg border border-indigo-100 bg-indigo-50/30 p-2">
                            {(q.options ?? []).map((opt, optIdx) => {
                              const letter = String.fromCharCode(65 + optIdx);
                              return (
                                <div key={optIdx} className="flex items-center gap-1.5">
                                  <span className="w-5 text-center text-[11px] font-bold text-indigo-700">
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
                                    className="flex-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px]"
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
                            className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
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
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10px] font-semibold text-slate-600 hover:border-indigo-200 hover:text-indigo-700"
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
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <p className="text-xs font-bold text-slate-800">{t.teacher.asgRubricTitle}</p>
                      {rubric.length > 0 && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
                            rubricSum === maxScore
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {t.teacher.asgRubricSumLabel}: {rubricSum}/{maxScore}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setRubric((prev) => [
                          ...prev,
                          { criterion: "", maxPoints: 20, description: "" },
                        ])
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
                    >
                      <Plus className="h-3 w-3" />
                      <span>{t.teacher.asgAddRubricBtn}</span>
                    </button>
                  </div>
                  {rubric.length > 0 && rubricSum !== maxScore && (
                    <p className="mb-2 inline-flex items-center gap-1 text-[11px] font-medium text-amber-700">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {t.teacher.asgRubricMismatchWarn}
                    </p>
                  )}
                  <div className="space-y-2">
                    {rubric.map((r, idx) => (
                      <div
                        key={idx}
                        className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-2.5 text-xs"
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
                            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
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
                            className="w-16 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={() => setRubric((prev) => prev.filter((_, i) => i !== idx))}
                            className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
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
                          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] focus:border-indigo-500 focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                        />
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
                {asgError && <p className="text-xs font-medium text-rose-600">{asgError}</p>}
              </form>
            </div>

            {/* Sticky Drawer Footer */}
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                {t.confirm.cancel}
              </button>
              <button
                type="button"
                disabled={savingAsg || !hasAnyTitle || !selectedClassId}
                onClick={() => void handleSaveAssignment(null, "draft")}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {t.teacher.asgSaveDraftBtn}
              </button>
              <button
                type="submit"
                form="assignment-drawer-form"
                disabled={savingAsg || !hasAnyTitle || !selectedClassId}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{t.teacher.asgPublishBtn}</span>
              </button>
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
              className="fixed right-5 top-5 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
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
        panelClassName="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl"
      >
        {cloneSourceAsg && (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">{t.loop7.cloneModalTitle}</h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  {t.loop7.cloneSelectClasses} ({pick(cloneSourceAsg.titleZh, cloneSourceAsg.titleEn)})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCloneSourceAsg(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-56 space-y-2 overflow-y-auto rounded-xl border border-slate-200 p-3">
              {classes
                .filter((cls) => cls.id !== cloneSourceAsg.classId)
                .map((cls) => {
                  const checked = cloneClassIds.includes(cls.id);
                  return (
                    <label
                      key={cls.id}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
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
                        className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                      />
                      <span className="font-medium text-slate-800">
                        {pick(cls.className, cls.classNameEn)}
                      </span>
                      <span className="text-[11px] text-slate-400">({cls.subject})</span>
                    </label>
                  );
                })}
              {classes.filter((cls) => cls.id !== cloneSourceAsg.classId).length === 0 && (
                <p className="text-xs text-slate-400">{t.teacher.noClassesYet}</p>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCloneSourceAsg(null)}
                className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                {t.confirm.cancel}
              </button>
              <button
                type="button"
                disabled={cloningAsg || cloneClassIds.length === 0}
                onClick={() => void handleCloneSubmit()}
                className="rounded-xl bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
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
        panelClassName="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl"
      >
        {returnTargetSub && (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">{t.loop7.returnModalTitle}</h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  {returnTargetSub.studentName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReturnTargetSub(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">
                {t.loop7.returnReasonLabel}
              </label>
              <textarea
                rows={4}
                value={returnReasonInput}
                onChange={(e) => setReturnReasonInput(e.target.value)}
                placeholder={t.loop7.returnReasonPlaceholder}
                className="mt-1.5 w-full rounded-xl border border-slate-200 p-2.5 text-xs text-slate-800 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReturnTargetSub(null)}
                className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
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
    </div>
  );
}
