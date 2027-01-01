import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BookOpenCheck,
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  FileUp,
  FolderOpen,
  Globe,
  Library,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import type {
  AssignmentCategory,
  AssignmentItem,
  AssignmentQuestion,
  AssignmentRubricItem,
  ClassStudentSummary,
  ClassStudyGroup,
  GradeReleasePolicy,
  LessonPlanToAssignmentDraft,
  OerQuestionItem,
  RubricTemplateItem,
  SchoolClassSummary,
  SchoolQuestionItem,
  TextbookChapterNode,
  TextbookSummary,
} from "@shared/types";
import {
  buildStorageDownloadUrl,
  cloneAssignment,
  collectQuestionsFromAssignmentApi,
  createClassAssignment,
  fetchOerQuestionsApi,
  fetchTextbookDetail,
  fetchTextbooks,
  generateAssignmentAI,
  getActiveProviderRequestConfig,
  listClassAssignments,
  listClassStudents,
  listClassStudyGroups,
  listSchoolQuestionsApi,
  loadClientAISettings,
  parseExamToAssignmentApi,
  updateAssignment,
} from "@/api";
import { useTeacherDraftGuard } from "@/hooks/useTeacherDraftGuard";
import { listClassesByStatus, type ClassLifecycleSummary } from "@/lib/class-lifecycle-api";
import { InlineStructuredDraftShell } from "@/features/agent/InlineStructuredDraftShell";
import { WorkspacePageView } from "@/features/shell/WorkspaceRouteContext";
import {
  convertAssignmentQuestionsToDrafts,
  convertDraftsToAssignmentQuestions,
  convertOerQuestionsToAssignmentQuestions,
  convertSchoolQuestionsToAssignmentQuestions,
  formatAssignmentQuestionTypeLabel,
  formatOerSubjectLabel,
  formatQuestionsToAssignmentDescription,
  formatTextbookChapterOptionLabel,
  getDefaultPointsForOerDifficulty,
  inferOerQuestionType,
  mergeUniqueKnowledgePoints,
  normalizeSubjectCodeForOer,
  parseExamQuestionsDraft,
  parseRubricDraft,
  QUESTION_TYPE_LABELS,
  requestStructuredAIDraft,
  resolveFlatTextbookChapters,
  type StructuredQuestionDraft,
  type StructuredQuestionType,
} from "@/features/agent/structuredDraftParsers";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/sonner";
import { InAppDocumentPreviewDialog } from "@/features/shared/InAppDocumentPreviewDialog";
import { Textarea } from "@/components/ui/textarea";
import {
  extractSubjectToolBlocks,
  removeSubjectToolBlockAt,
  type SubjectToolBlockMatch,
} from "@/features/subject-tools/block-codec";
import { SubjectToolContentRenderer } from "@/features/subject-tools/SubjectToolContentRenderer";
import { RubricItemsEditor } from "./RubricItemsEditor";
import {
  cloneRubricItems,
  hasCustomRubricEdits,
  validateRubricItemsClient,
} from "./rubricTemplateHelpers";
import {
  buildAssignmentDraftEntityId,
  buildCloneAssignmentPayload,
  buildCreateTargetClassIds,
  buildDefaultAssignmentDueAt,
  createAssignmentBaselineFromItem,
  createEmptyAssignmentDraftBaseline,
  DEFAULT_RUBRIC_ITEMS,
  formatDraftTimeLabel,
  isAssignmentDraftDirty,
  normalizeRestoredAssignmentDraft,
  resolveAssignmentPrefillFormValues,
  type AssignmentDrawerSlot,
  type AssignmentEditorSession,
  type AssignmentTargetMode,
  type TeacherAssignmentDraftData,
} from "./teacherAssignmentHelpers";
import { useI18nNamespace } from "@/i18n/context";

const LazyRubricTemplatePickerPopover = lazy(() =>
  import("./RubricTemplateManagerSheet").then((m) => ({
    default: m.RubricTemplatePickerPopover,
  })),
);

const LazySaveRubricTemplatePopover = lazy(() =>
  import("./RubricTemplateManagerSheet").then((m) => ({
    default: m.SaveRubricTemplatePopover,
  })),
);

export interface AssignmentEditorDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  openSession: AssignmentEditorSession;
  classes: SchoolClassSummary[];
  activeClass: SchoolClassSummary | null;
  selectedClassId: string;
  currentUserId?: string;
  schoolId?: string;
  guardWrite: (actionLabel: string) => boolean;
  onSaved: (classId: string) => Promise<void>;
  bankRefreshNonce?: number;
  rubricTemplatesRefreshNonce?: number;
  onRubricTemplateSaved?: () => void;
}

export const AssignmentEditorDrawer = memo(function AssignmentEditorDrawer({
  open: editorOpen,
  onOpenChange: setEditorOpen,
  openSession,
  classes,
  activeClass,
  selectedClassId,
  currentUserId,
  schoolId,
  guardWrite,
  onSaved,
  bankRefreshNonce = 0,
  rubricTemplatesRefreshNonce = 0,
  onRubricTemplateSaved,
}: AssignmentEditorDrawerProps) {
  const { tn } = useI18nNamespace("teacher");
  const [editingAsg, setEditingAsg] = useState<AssignmentItem | null>(null);
  const [drawerSlot, setDrawerSlot] = useState<AssignmentDrawerSlot>("none");
  const [rubricExpanded, setRubricExpanded] = useState(false);
  const [advancedConfigExpanded, setAdvancedConfigExpanded] = useState(false);
  const [formTitle, setFormTitle] = useState("");
  const [formTitleEn, setFormTitleEn] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formDescEn, setFormDescEn] = useState("");
  const [formDueAt, setFormDueAt] = useState(() => buildDefaultAssignmentDueAt());
  const [formPublishAt, setFormPublishAt] = useState("");
  const [formAssignmentType, setFormAssignmentType] = useState<AssignmentCategory>("homework");
  const [formMaxScore, setFormMaxScore] = useState("100");
  const [formStatus, setFormStatus] = useState<"draft" | "published" | "closed">("published");
  const [formAllowComments, setFormAllowComments] = useState(true);
  const [formRubric, setFormRubric] = useState<AssignmentRubricItem[]>(DEFAULT_RUBRIC_ITEMS);
  const [gradeReleasePolicy, setGradeReleasePolicy] = useState<GradeReleasePolicy>("immediate");
  const [targetMode, setTargetMode] = useState<AssignmentTargetMode>("all");
  const [selectedTargetGroupIds, setSelectedTargetGroupIds] = useState<string[]>([]);
  const [selectedTargetStudentIds, setSelectedTargetStudentIds] = useState<string[]>([]);
  const [textbookId, setTextbookId] = useState("");
  const [chapterId, setChapterId] = useState("");
  const [lateWindowMinutes, setLateWindowMinutes] = useState(0);
  const [lateDeductPercent, setLateDeductPercent] = useState(0);
  const [timeLimitGraceSeconds, setTimeLimitGraceSeconds] = useState(0);
  const [attachmentKey, setAttachmentKey] = useState("");
  const [attachmentPreviewOpen, setAttachmentPreviewOpen] = useState(false);
  const [draftBaseline, setDraftBaseline] = useState<TeacherAssignmentDraftData>(() =>
    createEmptyAssignmentDraftBaseline(buildDefaultAssignmentDueAt()),
  );
  const [savingAsg, setSavingAsg] = useState(false);
  const [selectedTargetClassIds, setSelectedTargetClassIds] = useState<string[]>([]);
  const [structuredQuestions, setStructuredQuestions] = useState<AssignmentQuestion[]>([]);
  const [draftKnowledgePoints, setDraftKnowledgePoints] = useState<string[]>([]);
  const [structuredQuestionsExpanded, setStructuredQuestionsExpanded] = useState(false);
  const [pendingOverwriteDraft, setPendingOverwriteDraft] =
    useState<LessonPlanToAssignmentDraft | null>(null);

  // Built-in Reuse / Cross-Class Clone slot state
  const [reusePinnedAssignment, setReusePinnedAssignment] = useState<AssignmentItem | null>(null);
  const [reuseAllSourceClasses, setReuseAllSourceClasses] = useState<
    Array<SchoolClassSummary | ClassLifecycleSummary>
  >(classes);
  const [loadingReuseSourceClasses, setLoadingReuseSourceClasses] = useState(false);
  const [reuseSourceClassId, setReuseSourceClassId] = useState("");
  const [reuseSourceAssignments, setReuseSourceAssignments] = useState<AssignmentItem[]>([]);
  const [loadingReuseSourceAssignments, setLoadingReuseSourceAssignments] = useState(false);
  const [reuseSelectedAssignmentId, setReuseSelectedAssignmentId] = useState("");
  const [reuseTargetClassIds, setReuseTargetClassIds] = useState<string[]>([]);
  const [reuseDueAtInput, setReuseDueAtInput] = useState(() => buildDefaultAssignmentDueAt());
  const [reusePublishAtInput, setReusePublishAtInput] = useState("");
  const [reuseCloneStatus, setReuseCloneStatus] = useState<"published" | "draft">("published");
  const [reuseSubmitting, setReuseSubmitting] = useState(false);

  const assignableClasses = useMemo(
    () => classes.filter((cls) => !cls.archivedAt),
    [classes],
  );
  const extraTargetClassIds = useMemo(
    () => buildCreateTargetClassIds(activeClass?.id ?? "", selectedTargetClassIds),
    [activeClass?.id, selectedTargetClassIds],
  );

  // Contextual options for targeting & textbook binding
  const [classStudyGroups, setClassStudyGroups] = useState<ClassStudyGroup[]>([]);
  const [classStudents, setClassStudents] = useState<ClassStudentSummary[]>([]);
  const [textbooks, setTextbooks] = useState<TextbookSummary[]>([]);
  const [textbookChapters, setTextbookChapters] = useState<TextbookChapterNode[]>([]);

  // Built-in Question Bank slot state (School Bank + OER Public Bank)
  const [bankQuestions, setBankQuestions] = useState<SchoolQuestionItem[]>([]);
  const [oerBankQuestions, setOerBankQuestions] = useState<OerQuestionItem[]>([]);
  const [bankSourceFilter, setBankSourceFilter] = useState<"all" | "school" | "oer">("all");
  const [bankSubjectFilter, setBankSubjectFilter] = useState<string>("class");
  const [bankDifficultyFilter, setBankDifficultyFilter] = useState<string>("all");
  const [bankQuestionTypeFilter, setBankQuestionTypeFilter] = useState<string>("all");
  const [bankKnowledgeFilter, setBankKnowledgeFilter] = useState<string>("all");
  const [bankSearchQuery, setBankSearchQuery] = useState("");
  const [selectedBankIds, setSelectedBankIds] = useState<string[]>([]);
  const [expandedBankKeys, setExpandedBankKeys] = useState<Record<string, boolean>>({});
  const [syncSelectedOerToSchoolBank, setSyncSelectedOerToSchoolBank] = useState(true);
  const [fillingBankQuestions, setFillingBankQuestions] = useState(false);
  const [loadingBank, setLoadingBank] = useState(false);
  const [oerLoadWarning, setOerLoadWarning] = useState<string | null>(null);
  const bankAbortRef = useRef<AbortController | null>(null);

  // Built-in AI Exam Parse & Structured Split slot state
  const [examFile, setExamFile] = useState<File | null>(null);
  const [examFileDragOver, setExamFileDragOver] = useState(false);
  const examFileInputRef = useRef<HTMLInputElement | null>(null);
  const [examPasteText, setExamPasteText] = useState("");
  const [examParsedTitleHint, setExamParsedTitleHint] = useState("");
  const [questionDraftNonce, setQuestionDraftNonce] = useState(0);
  const [rubricDraftNonce, setRubricDraftNonce] = useState(0);
  const [pendingApplyRubricTemplate, setPendingApplyRubricTemplate] =
    useState<RubricTemplateItem | null>(null);
  const [importedRubricNoticePoints, setImportedRubricNoticePoints] = useState<number | null>(null);

  const applyRubricTemplateToForm = useCallback((tpl: RubricTemplateItem) => {
    const cloned = cloneRubricItems(tpl.items);
    setFormRubric(cloned);
    setRubricExpanded(true);
    const tplTotal =
      tpl.totalPoints > 0
        ? tpl.totalPoints
        : cloned.reduce((sum, item) => sum + (Number(item.maxPoints) || 0), 0);
    setImportedRubricNoticePoints(tplTotal);
    toast.success(`已导入量规模板「${tpl.title}」（${cloned.length} 项 · ${tplTotal} 分）`);
  }, []);

  const handleRequestSelectRubricTemplate = useCallback(
    (tpl: RubricTemplateItem) => {
      if (hasCustomRubricEdits(formRubric, draftBaseline.rubric)) {
        setPendingApplyRubricTemplate(tpl);
        return;
      }
      applyRubricTemplateToForm(tpl);
    },
    [applyRubricTemplateToForm, draftBaseline.rubric, formRubric],
  );

  const loadBankQuestions = useCallback(async () => {
    bankAbortRef.current?.abort();
    const controller = new AbortController();
    bankAbortRef.current = controller;
    setLoadingBank(true);
    setOerLoadWarning(null);

    const effectiveSubject =
      bankSubjectFilter === "all"
        ? undefined
        : bankSubjectFilter === "class"
          ? activeClass?.subject || undefined
          : bankSubjectFilter;
    const oerSubjectCode = effectiveSubject
      ? normalizeSubjectCodeForOer(effectiveSubject) || undefined
      : undefined;
    const effectiveDifficulty =
      bankDifficultyFilter !== "all" ? bankDifficultyFilter : undefined;

    try {
      const [schoolRes, oerRes] = await Promise.allSettled([
        listSchoolQuestionsApi(
          {
            subject: effectiveSubject,
            difficulty: effectiveDifficulty,
          },
          controller.signal,
        ),
        fetchOerQuestionsApi(
          {
            subjectCode: oerSubjectCode,
            difficulty: effectiveDifficulty,
          },
          controller.signal,
        ),
      ]);

      if (controller.signal.aborted) return;

      if (schoolRes.status === "fulfilled") {
        setBankQuestions(schoolRes.value.questions ?? []);
      } else {
        setBankQuestions([]);
      }

      if (oerRes.status === "fulfilled") {
        setOerBankQuestions(oerRes.value.questions ?? []);
      } else {
        setOerBankQuestions([]);
        setOerLoadWarning("OER 公共题库暂不可用，当前仅展示校本题库。");
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoadingBank(false);
      }
    }
  }, [activeClass?.subject, bankDifficultyFilter, bankSubjectFilter]);

  useEffect(() => {
    if (editorOpen && drawerSlot === "bank") {
      void loadBankQuestions();
    }
    return () => {
      bankAbortRef.current?.abort();
    };
  }, [bankRefreshNonce, drawerSlot, editorOpen, loadBankQuestions]);

  const assignmentDraftData = useMemo<TeacherAssignmentDraftData>(
    () => ({
      titleZh: formTitle,
      titleEn: formTitleEn,
      descriptionZh: formDesc,
      descriptionEn: formDescEn,
      dueAt: formDueAt,
      publishAt: formPublishAt,
      assignmentType: formAssignmentType,
      maxScore: formMaxScore,
      status: formStatus,
      rubric: formRubric,
      gradeReleasePolicy,
      targetMode,
      selectedTargetGroupIds,
      selectedTargetStudentIds,
      textbookId,
      chapterId,
      lateWindowMinutes,
      lateDeductPercent,
      timeLimitGraceSeconds,
      attachmentKey,
    }),
    [
      formTitle,
      formTitleEn,
      formDesc,
      formDescEn,
      formDueAt,
      formPublishAt,
      formAssignmentType,
      formMaxScore,
      formStatus,
      formRubric,
      gradeReleasePolicy,
      targetMode,
      selectedTargetGroupIds,
      selectedTargetStudentIds,
      textbookId,
      chapterId,
      lateWindowMinutes,
      lateDeductPercent,
      timeLimitGraceSeconds,
      attachmentKey,
    ],
  );

  const assignmentDraftDirty = useMemo(
    () => isAssignmentDraftDirty(assignmentDraftData, draftBaseline),
    [assignmentDraftData, draftBaseline],
  );

  const draftEntityId = useMemo(
    () => buildAssignmentDraftEntityId(editingAsg?.id ?? null, selectedClassId || activeClass?.id),
    [editingAsg?.id, selectedClassId, activeClass?.id],
  );

  const applyDraftSnapshotToForm = useCallback((snapshot: TeacherAssignmentDraftData) => {
    setFormTitle(snapshot.titleZh);
    setFormTitleEn(snapshot.titleEn);
    setFormDesc(snapshot.descriptionZh);
    setFormDescEn(snapshot.descriptionEn);
    setFormDueAt(snapshot.dueAt);
    setFormPublishAt(snapshot.publishAt);
    setFormAssignmentType(snapshot.assignmentType);
    setFormMaxScore(snapshot.maxScore);
    setFormStatus(snapshot.status);
    setFormRubric(snapshot.rubric);
    setGradeReleasePolicy(snapshot.gradeReleasePolicy);
    setTargetMode(snapshot.targetMode);
    setSelectedTargetGroupIds(snapshot.selectedTargetGroupIds);
    setSelectedTargetStudentIds(snapshot.selectedTargetStudentIds);
    setTextbookId(snapshot.textbookId);
    setChapterId(snapshot.chapterId);
    setLateWindowMinutes(snapshot.lateWindowMinutes);
    setLateDeductPercent(snapshot.lateDeductPercent);
    setTimeLimitGraceSeconds(snapshot.timeLimitGraceSeconds);
    setAttachmentKey(snapshot.attachmentKey);
  }, []);

  const handleRestoreAssignmentDraft = useCallback(
    (rawDraft: Partial<TeacherAssignmentDraftData>) => {
      const normalized = normalizeRestoredAssignmentDraft(rawDraft, buildDefaultAssignmentDueAt());
      applyDraftSnapshotToForm(normalized);
      if (
        normalized.gradeReleasePolicy !== "immediate" ||
        normalized.targetMode !== "all" ||
        normalized.textbookId ||
        normalized.chapterId ||
        normalized.lateWindowMinutes > 0 ||
        normalized.lateDeductPercent > 0 ||
        normalized.timeLimitGraceSeconds > 0 ||
        normalized.attachmentKey
      ) {
        setAdvancedConfigExpanded(true);
      }
      toast.success("已恢复未提交的作业本地草稿");
    },
    [applyDraftSnapshotToForm],
  );

  const {
    pendingDraft: pendingAssignmentDraft,
    draftSavedAt: assignmentDraftSavedAt,
    restorePendingDraft: restoreAssignmentDraft,
    discardPendingDraft: discardAssignmentDraft,
    clearDraft: clearAssignmentDraft,
  } = useTeacherDraftGuard<TeacherAssignmentDraftData>({
    enabled: editorOpen,
    userId: currentUserId || "teacher-local",
    schoolId: schoolId || "default",
    entityType: "assignment",
    entityId: draftEntityId,
    data: assignmentDraftData,
    isDirty: assignmentDraftDirty,
    onRestore: handleRestoreAssignmentDraft,
  });

  const applyPrefillDraftToForm = useCallback(
    (draft: LessonPlanToAssignmentDraft) => {
      const defaultDue = buildDefaultAssignmentDueAt();
      const baseline = createEmptyAssignmentDraftBaseline(defaultDue);
      const { snapshot: nextSnapshot, selectedTargetClassIds: nextTargetClassIds } =
        resolveAssignmentPrefillFormValues(draft, {
          activeClassId: activeClass?.id,
          fallbackDueAt: defaultDue,
        });
      setEditingAsg(null);
      setFormAllowComments(true);
      setSelectedTargetClassIds(nextTargetClassIds);
      applyDraftSnapshotToForm(nextSnapshot);
      setDraftBaseline(baseline);
      setStructuredQuestions(draft.questions ?? []);
      setDraftKnowledgePoints(draft.knowledgePoints ?? []);
      setStructuredQuestionsExpanded(Boolean(draft.questions && draft.questions.length > 0));
      setRubricExpanded(false);
      setAdvancedConfigExpanded(
        Boolean(
          nextSnapshot.targetMode !== "all" ||
            draft.textbookId ||
            draft.chapterId ||
            nextSnapshot.titleEn ||
            nextSnapshot.descriptionEn,
        ),
      );
      setSelectedBankIds([]);
      setBankSearchQuery("");
      setExamFile(null);
      setExamPasteText("");
      setExamParsedTitleHint("");
      setDrawerSlot("none");
      toast.success(
        draft.lockedTargetStudent
          ? `已为「${draft.lockedTargetStudent.name}」载入定向巩固作业草稿`
          : draft.sourceLessonPlanId
            ? `已从教案载入结构化作业草稿《${draft.titleZh}》`
            : "已载入跨页作业草稿，请确认后发布",
      );
    },
    [activeClass?.id, applyDraftSnapshotToForm],
  );

  // Initialize form whenever a new create/edit drawer session is opened
  const lastAppliedNonceRef = useRef(0);
  useEffect(() => {
    if (openSession.nonce === 0 || openSession.nonce === lastAppliedNonceRef.current) return;
    lastAppliedNonceRef.current = openSession.nonce;
    setImportedRubricNoticePoints(null);

    if (openSession.editingAsg) {
      const asg = openSession.editingAsg;
      const baseline = createAssignmentBaselineFromItem(asg);
      setEditingAsg(asg);
      setFormAllowComments(asg.allowComments ?? true);
      applyDraftSnapshotToForm(baseline);
      setDraftBaseline(baseline);
      setStructuredQuestions(asg.questions ?? []);
      setDraftKnowledgePoints(asg.knowledgePoints ?? []);
      setStructuredQuestionsExpanded(Boolean(asg.questions && asg.questions.length > 0));
      setRubricExpanded(Boolean(asg.rubric && asg.rubric.length > 0));
      setAdvancedConfigExpanded(
        baseline.gradeReleasePolicy !== "immediate" ||
          baseline.targetMode !== "all" ||
          Boolean(baseline.textbookId) ||
          baseline.lateWindowMinutes > 0 ||
          baseline.lateDeductPercent > 0 ||
          baseline.timeLimitGraceSeconds > 0 ||
          Boolean(baseline.attachmentKey),
      );
      setDrawerSlot("none");
    } else if (openSession.prefillDraft) {
      if (editorOpen && assignmentDraftDirty) {
        setPendingOverwriteDraft(openSession.prefillDraft);
      } else {
        applyPrefillDraftToForm(openSession.prefillDraft);
      }
    } else {
      const defaultDue = buildDefaultAssignmentDueAt();
      const baseline = createEmptyAssignmentDraftBaseline(defaultDue);
      setEditingAsg(null);
      setFormAllowComments(true);
      setSelectedTargetClassIds(activeClass?.id ? [activeClass.id] : []);
      applyDraftSnapshotToForm(baseline);
      setDraftBaseline(baseline);
      setStructuredQuestions([]);
      setDraftKnowledgePoints([]);
      setStructuredQuestionsExpanded(false);
      setRubricExpanded(false);
      setAdvancedConfigExpanded(false);
      setSelectedBankIds([]);
      setBankSearchQuery(openSession.initialBankSearchQuery ?? "");
      setExamFile(null);
      setExamPasteText("");
      setExamParsedTitleHint("");
      setDrawerSlot(openSession.initialSlot);
      if (openSession.initialSlot === "bank") {
        void loadBankQuestions();
      }
      if (openSession.initialSlot === "reuse") {
        setReuseDueAtInput(buildDefaultAssignmentDueAt());
        setReusePublishAtInput("");
        setReuseCloneStatus("published");
        setReuseSubmitting(false);
        if (openSession.reuseSourceAssignment) {
          setReusePinnedAssignment(openSession.reuseSourceAssignment);
          setReuseSelectedAssignmentId(openSession.reuseSourceAssignment.id);
          setReuseSourceClassId(openSession.reuseSourceAssignment.classId || activeClass?.id || "");
          setReuseTargetClassIds(assignableClasses.length === 1 ? [assignableClasses[0].id] : []);
        } else {
          setReusePinnedAssignment(null);
          setReuseSelectedAssignmentId("");
          setReuseSourceAssignments([]);
          setReuseTargetClassIds(activeClass?.id ? [activeClass.id] : []);
          const fallbackOther =
            classes.find((cls) => cls.id !== activeClass?.id)?.id ?? activeClass?.id ?? "";
          setReuseSourceClassId(fallbackOther);
        }
      }
    }
  }, [
    openSession,
    activeClass?.id,
    assignableClasses,
    classes,
    applyDraftSnapshotToForm,
    applyPrefillDraftToForm,
    assignmentDraftDirty,
    editorOpen,
    loadBankQuestions,
  ]);

  // Reset clean form state when switching target class while creating a new assignment
  const prevCreateClassIdRef = useRef(selectedClassId);
  useEffect(() => {
    if (prevCreateClassIdRef.current !== selectedClassId) {
      prevCreateClassIdRef.current = selectedClassId;
      if (editorOpen && !editingAsg) {
        const baseline = createEmptyAssignmentDraftBaseline(buildDefaultAssignmentDueAt());
        applyDraftSnapshotToForm(baseline);
        setDraftBaseline(baseline);
        setSelectedTargetClassIds(selectedClassId ? [selectedClassId] : []);
      }
    }
  }, [selectedClassId, editorOpen, editingAsg, applyDraftSnapshotToForm]);

  // Load class groups, students, and textbooks when assignment drawer opens
  useEffect(() => {
    if (!editorOpen || !activeClass?.id) return;
    let cancelled = false;
    void Promise.allSettled([
      listClassStudyGroups(activeClass.id),
      listClassStudents(activeClass.id),
      fetchTextbooks({ subject: activeClass.subject, grade: activeClass.gradeLevel }),
    ]).then(([groupsRes, studentsRes, textbooksRes]) => {
      if (cancelled) return;
      if (groupsRes.status === "fulfilled") {
        setClassStudyGroups(groupsRes.value.studyGroups ?? []);
      }
      if (studentsRes.status === "fulfilled") {
        setClassStudents(studentsRes.value.students ?? []);
      }
      if (textbooksRes.status === "fulfilled") {
        setTextbooks(textbooksRes.value.textbooks ?? []);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [editorOpen, activeClass?.id, activeClass?.subject, activeClass?.gradeLevel]);

  // Load textbook chapters whenever a textbook is selected
  useEffect(() => {
    if (!editorOpen || !textbookId) {
      setTextbookChapters([]);
      return;
    }
    let cancelled = false;
    void fetchTextbookDetail(textbookId)
      .then((res) => {
        if (!cancelled) {
          setTextbookChapters(resolveFlatTextbookChapters(res));
        }
      })
      .catch(() => {
        if (!cancelled) setTextbookChapters([]);
      });
    return () => {
      cancelled = true;
    };
  }, [editorOpen, textbookId]);

  // Load all accessible classes (including archived historical classes) when reuse slot is active
  useEffect(() => {
    if (!editorOpen || drawerSlot !== "reuse" || reusePinnedAssignment) return;
    let cancelled = false;
    setLoadingReuseSourceClasses(true);
    void listClassesByStatus("all")
      .then((res) => {
        if (cancelled) return;
        const fetched = res.classes ?? [];
        const merged = fetched.length > 0 ? fetched : classes;
        setReuseAllSourceClasses(merged);
        setReuseSourceClassId((prev) => {
          if (prev && merged.some((cls) => cls.id === prev)) return prev;
          const preferOther = merged.find((cls) => cls.id !== activeClass?.id);
          return preferOther?.id ?? merged[0]?.id ?? "";
        });
      })
      .catch(() => {
        if (!cancelled) {
          setReuseAllSourceClasses(classes);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingReuseSourceClasses(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editorOpen, drawerSlot, reusePinnedAssignment, classes, activeClass?.id]);

  // Load assignments of the selected source class in reuse slot
  useEffect(() => {
    if (!editorOpen || drawerSlot !== "reuse" || reusePinnedAssignment || !reuseSourceClassId) {
      return;
    }
    let cancelled = false;
    setLoadingReuseSourceAssignments(true);
    setReuseSelectedAssignmentId("");
    void listClassAssignments(reuseSourceClassId)
      .then((res) => {
        if (cancelled) return;
        const list = res.assignments ?? [];
        setReuseSourceAssignments(list);
        if (list.length > 0) {
          setReuseSelectedAssignmentId(list[0].id);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReuseSourceAssignments([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingReuseSourceAssignments(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editorOpen, drawerSlot, reusePinnedAssignment, reuseSourceClassId]);

  const effectiveReuseSourceAssignment = useMemo(() => {
    if (reusePinnedAssignment) return reusePinnedAssignment;
    return reuseSourceAssignments.find((item) => item.id === reuseSelectedAssignmentId) ?? null;
  }, [reusePinnedAssignment, reuseSourceAssignments, reuseSelectedAssignmentId]);

  const reuseOtherParallelClassIds = useMemo(
    () => assignableClasses.filter((cls) => cls.id !== activeClass?.id).map((cls) => cls.id),
    [assignableClasses, activeClass?.id],
  );

  const handleToggleReuseTargetClass = (classId: string, checked: boolean) => {
    setReuseTargetClassIds((prev) =>
      checked
        ? prev.includes(classId)
          ? prev
          : [...prev, classId]
        : prev.filter((id) => id !== classId),
    );
  };

  const handleSubmitReuseClone = async () => {
    if (!guardWrite(reusePinnedAssignment ? "克隆作业到其他班" : "复用其他班作业")) return;
    const sourceId = reusePinnedAssignment ? reusePinnedAssignment.id : reuseSelectedAssignmentId;
    if (!sourceId) {
      toast.error("请先选择要复用的源作业");
      return;
    }
    const payload = buildCloneAssignmentPayload({
      targetClassIds: reuseTargetClassIds,
      dueAt: reuseDueAtInput,
      publishAt: reusePublishAtInput || null,
      status: reuseCloneStatus,
    });
    if (payload.targetClassIds.length === 0) {
      toast.error("请至少选择 1 个目标班级");
      return;
    }
    setReuseSubmitting(true);
    try {
      const res = await cloneAssignment(sourceId, payload);
      const count = res.assignments?.length || payload.targetClassIds.length;
      toast.success(
        `已成功克隆至 ${count} 个班级${reuseCloneStatus === "draft" ? "（草稿）" : ""}`,
      );
      setEditorOpen(false);
      if (activeClass?.id && payload.targetClassIds.includes(activeClass.id)) {
        await onSaved(activeClass.id);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "克隆作业失败");
    } finally {
      setReuseSubmitting(false);
    }
  };

  const handleSwitchDrawerSlot = (nextSlot: AssignmentDrawerSlot) => {
    setDrawerSlot(nextSlot);
    if (nextSlot === "reuse") {
      if (!reusePinnedAssignment && reuseTargetClassIds.length === 0 && activeClass?.id) {
        setReuseTargetClassIds([activeClass.id]);
      }
      if (!reuseSourceClassId) {
        const fallbackOther =
          classes.find((cls) => cls.id !== activeClass?.id)?.id ?? activeClass?.id ?? "";
        setReuseSourceClassId(fallbackOther);
      }
    }
  };

  const unifiedBankQuestions = useMemo(() => {
    const schoolItems = bankQuestions.map((item) => ({
      key: `school:${item.id}`,
      source: "school" as const,
      id: item.id,
      stem: item.stem,
      subjectLabel: formatOerSubjectLabel(item.subject),
      subjectCode: normalizeSubjectCodeForOer(item.subject),
      difficulty: (item.difficulty || "medium").toLowerCase(),
      questionType: item.questionType,
      points: Math.max(1, Math.round(Number(item.defaultPoints) || 5)),
      options: Array.isArray(item.options) ? item.options : [],
      answerKey: item.answerKey ?? "",
      explanation: item.explanation ?? "",
      knowledgePoints: Array.isArray(item.knowledgePoints) ? item.knowledgePoints : [],
      sourceName: "校本题库",
      contentLicense: "",
      raw: item,
    }));

    const oerItems = oerBankQuestions.map((item) => ({
      key: `oer:${item.id}`,
      source: "oer" as const,
      id: item.id,
      stem: item.questionText,
      subjectLabel: formatOerSubjectLabel(item.subjectCode),
      subjectCode: normalizeSubjectCodeForOer(item.subjectCode),
      difficulty: (item.difficulty || "medium").toLowerCase(),
      questionType: inferOerQuestionType(item),
      points: getDefaultPointsForOerDifficulty(item.difficulty),
      options: Array.isArray(item.options) ? item.options : [],
      answerKey: item.answerKey ?? "",
      explanation: item.explanation ?? "",
      knowledgePoints: Array.isArray(item.knowledgePointRoutes) ? item.knowledgePointRoutes : [],
      sourceName: item.sourceName || "OER 公共题库",
      contentLicense: item.contentLicense || "CC-BY",
      raw: item,
    }));

    return [...schoolItems, ...oerItems];
  }, [bankQuestions, oerBankQuestions]);

  const bankKnowledgeOptions = useMemo(() => {
    const tags = new Set<string>();
    for (const ch of textbookChapters) {
      const title = (ch.titleZh ?? "").trim();
      if (title) tags.add(title);
      if (Array.isArray(ch.keyPoints)) {
        for (const kp of ch.keyPoints) {
          const clean = (kp ?? "").trim();
          if (clean) tags.add(clean);
        }
      }
    }
    for (const item of unifiedBankQuestions) {
      for (const kp of item.knowledgePoints) {
        const clean = (kp ?? "").trim();
        if (clean) tags.add(clean);
      }
    }
    return Array.from(tags).slice(0, 40);
  }, [textbookChapters, unifiedBankQuestions]);

  const filteredBankQuestions = useMemo(() => {
    const q = bankSearchQuery.trim().toLowerCase();
    return unifiedBankQuestions.filter((item) => {
      if (bankSourceFilter !== "all" && item.source !== bankSourceFilter) {
        return false;
      }
      if (bankDifficultyFilter !== "all" && item.difficulty !== bankDifficultyFilter) {
        return false;
      }
      if (bankQuestionTypeFilter !== "all" && item.questionType !== bankQuestionTypeFilter) {
        return false;
      }
      if (bankKnowledgeFilter !== "all") {
        const target = bankKnowledgeFilter.toLowerCase();
        const matchesKp =
          item.knowledgePoints.some((kp) => kp.toLowerCase().includes(target)) ||
          item.stem.toLowerCase().includes(target);
        if (!matchesKp) return false;
      }
      if (!q) return true;
      return (
        item.stem.toLowerCase().includes(q) ||
        item.subjectLabel.toLowerCase().includes(q) ||
        item.questionType.toLowerCase().includes(q) ||
        item.sourceName.toLowerCase().includes(q) ||
        item.contentLicense.toLowerCase().includes(q) ||
        item.knowledgePoints.some((kp) => kp.toLowerCase().includes(q))
      );
    });
  }, [
    bankDifficultyFilter,
    bankKnowledgeFilter,
    bankQuestionTypeFilter,
    bankSearchQuery,
    bankSourceFilter,
    unifiedBankQuestions,
  ]);

  const selectedBankSummary = useMemo(() => {
    const selectedSet = new Set(selectedBankIds);
    let schoolCount = 0;
    let oerCount = 0;
    for (const item of unifiedBankQuestions) {
      if (!selectedSet.has(item.key)) continue;
      if (item.source === "school") schoolCount += 1;
      else oerCount += 1;
    }
    return { schoolCount, oerCount, total: schoolCount + oerCount };
  }, [selectedBankIds, unifiedBankQuestions]);

  const rubricTotalPoints = useMemo(
    () => formRubric.reduce((sum, item) => sum + (Number(item.maxPoints) || 0), 0),
    [formRubric],
  );

  const structuredQuestionsTotalPoints = useMemo(
    () => structuredQuestions.reduce((sum, item) => sum + (Number(item.points) || 0), 0),
    [structuredQuestions],
  );

  const structuredQuestionTypeDistribution = useMemo(() => {
    const counts = new Map<string, number>();
    for (const q of structuredQuestions) {
      const label = formatAssignmentQuestionTypeLabel(q.type);
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return Array.from(counts.entries());
  }, [structuredQuestions]);

  const handleSaveAssignment = async () => {
    if (!activeClass || !guardWrite(editingAsg ? "编辑作业" : "发布新作业")) return;
    if (!formTitle.trim()) {
      toast.error("请输入作业标题");
      return;
    }
    setSavingAsg(true);
    try {
      const dueIso = new Date(formDueAt).toISOString();
      const publishIso =
        formPublishAt.trim() && !Number.isNaN(new Date(formPublishAt).getTime())
          ? new Date(formPublishAt).toISOString()
          : null;
      const maxScoreNum = Math.max(10, Number(formMaxScore) || 100);
      const advancedPayload = {
        gradeReleasePolicy,
        targetGroupIds: targetMode === "groups" ? selectedTargetGroupIds : [],
        targetStudentIds: targetMode === "students" ? selectedTargetStudentIds : [],
        textbookId: textbookId.trim() || null,
        chapterId: chapterId.trim() || null,
        lateWindowMinutes: lateWindowMinutes > 0 ? lateWindowMinutes : undefined,
        lateDeductPercent: lateDeductPercent > 0 ? lateDeductPercent : undefined,
        timeLimitGraceSeconds: timeLimitGraceSeconds > 0 ? timeLimitGraceSeconds : undefined,
        attachmentKey: attachmentKey.trim() || null,
      };
      if (editingAsg) {
        await updateAssignment(editingAsg.id, {
          titleZh: formTitle.trim(),
          titleEn: formTitleEn.trim() || formTitle.trim(),
          descriptionZh: formDesc.trim(),
          descriptionEn: formDescEn.trim() || formDesc.trim(),
          assignmentType: formAssignmentType,
          dueAt: dueIso,
          publishAt: publishIso,
          maxScore: maxScoreNum,
          status: formStatus,
          allowComments: formAllowComments,
          rubric: formRubric,
          questions: structuredQuestions,
          knowledgePoints: draftKnowledgePoints,
          ...advancedPayload,
        });
        toast.success("已更新作业详情");
      } else {
        await createClassAssignment(activeClass.id, {
          titleZh: formTitle.trim(),
          titleEn: formTitleEn.trim() || formTitle.trim(),
          descriptionZh: formDesc.trim() || "请按要求认真完成并上传解题过程。",
          descriptionEn:
            formDescEn.trim() || formDesc.trim() || "Complete the assignment carefully.",
          assignmentType: formAssignmentType,
          dueAt: dueIso,
          ...(publishIso ? { publishAt: publishIso } : {}),
          maxScore: maxScoreNum,
          status: formStatus,
          allowComments: formAllowComments,
          rubric: formRubric,
          ...(structuredQuestions.length > 0 ? { questions: structuredQuestions } : {}),
          ...(draftKnowledgePoints.length > 0 ? { knowledgePoints: draftKnowledgePoints } : {}),
          ...(extraTargetClassIds.length > 0 ? { targetClassIds: extraTargetClassIds } : {}),
          ...advancedPayload,
        });
        toast.success(
          extraTargetClassIds.length > 0
            ? `已同步发布至 ${extraTargetClassIds.length + 1} 个班级`
            : "已发布新作业",
        );
      }
      clearAssignmentDraft();
      setEditorOpen(false);
      await onSaved(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存作业失败");
    } finally {
      setSavingAsg(false);
    }
  };

  const handleFillQuestionsFromBank = async () => {
    if (selectedBankIds.length === 0 || fillingBankQuestions) return;
    const selectedSet = new Set(selectedBankIds);
    const pickedUnified = unifiedBankQuestions.filter((q) => selectedSet.has(q.key));
    if (pickedUnified.length === 0) return;

    const pickedSchool: SchoolQuestionItem[] = [];
    const pickedOer: OerQuestionItem[] = [];
    for (const item of pickedUnified) {
      if (item.source === "school") {
        pickedSchool.push(item.raw);
      } else {
        pickedOer.push(item.raw);
      }
    }

    const pickedText = pickedUnified
      .map((q, i) => {
        const sourceTag =
          q.source === "oer"
            ? ` [OER · ${q.sourceName}${q.contentLicense ? ` / ${q.contentLicense}` : ""}]`
            : "";
        return `${i + 1}. ${q.stem}${sourceTag}（${q.points}分）`;
      })
      .join("\n");
    setFormDesc((prev) => (prev ? `${prev}\n${pickedText}` : pickedText));

    const existingIds = structuredQuestions.map((q) => q.id);
    const schoolConverted = convertSchoolQuestionsToAssignmentQuestions(pickedSchool, existingIds);
    const oerConverted = convertOerQuestionsToAssignmentQuestions(pickedOer, [
      ...existingIds,
      ...schoolConverted.questions.map((q) => q.id),
    ]);

    const mergedQuestions = [...schoolConverted.questions, ...oerConverted.questions];
    const mergedKps = mergeUniqueKnowledgePoints(
      schoolConverted.knowledgePoints,
      oerConverted.knowledgePoints,
    );

    if (mergedQuestions.length > 0) {
      setStructuredQuestions((prev) => [...prev, ...mergedQuestions]);
      setStructuredQuestionsExpanded(true);
    }
    if (mergedKps.length > 0) {
      setDraftKnowledgePoints((prev) => mergeUniqueKnowledgePoints(prev, mergedKps));
    }

    let syncedOerCount = 0;
    if (syncSelectedOerToSchoolBank && pickedOer.length > 0 && oerConverted.questions.length > 0) {
      if (guardWrite("沉淀 OER 题目至校本题库")) {
        setFillingBankQuestions(true);
        try {
          const collected = await collectQuestionsFromAssignmentApi({
            assignmentId: editingAsg?.id,
            subjectCode:
              activeClass?.subject ||
              formatOerSubjectLabel(pickedOer[0]?.subjectCode) ||
              undefined,
            difficulty:
              bankDifficultyFilter !== "all"
                ? bankDifficultyFilter
                : pickedOer[0]?.difficulty || "medium",
            gradeLevel: activeClass?.gradeLevel ?? null,
            knowledgePoints: oerConverted.knowledgePoints,
            questions: oerConverted.questions,
          });
          syncedOerCount = collected.count || oerConverted.questions.length;
          void loadBankQuestions();
        } catch (err) {
          toast.warning(
            err instanceof Error
              ? `题目已回填至作业，但沉淀 OER 题目至校本题库失败：${err.message}`
              : "题目已回填至作业，但沉淀 OER 题目至校本题库失败",
          );
        } finally {
          setFillingBankQuestions(false);
        }
      }
    }

    const detailParts: string[] = [];
    if (mergedKps.length > 0) detailParts.push(`含 ${mergedKps.length} 个知识点`);
    if (syncedOerCount > 0) detailParts.push(`已同步沉淀 ${syncedOerCount} 道 OER 题目至校本题库`);
    toast.success(
      `已将 ${pickedUnified.length} 道结构化题目回填至作业${detailParts.length > 0 ? `（${detailParts.join("，")}）` : ""}`,
    );
    setSelectedBankIds([]);
  };

  const handleGenerateStructuredQuestionsDraft = async ({
    signal,
    setProgressText,
  }: {
    signal: AbortSignal;
    setProgressText: (text: string) => void;
  }): Promise<StructuredQuestionDraft[]> => {
    if (!activeClass) {
      throw new Error("请先选择目标班级");
    }
    if (!guardWrite("AI 结构化拆题")) {
      throw new Error("当前为体验沙盒模式，请登录后使用 AI 结构化拆题");
    }
    const aiConfig = getActiveProviderRequestConfig(loadClientAISettings(currentUserId));
    if (examFile) {
      const res = await parseExamToAssignmentApi({
        file: examFile,
        subject: activeClass.subject || "数学",
        gradeLevel: activeClass.gradeLevel || 9,
        maxScore: Math.max(10, Number(formMaxScore) || 100),
        provider: aiConfig.provider,
        model: aiConfig.model,
        apiKey: aiConfig.apiKey,
        baseUrl: aiConfig.baseUrl,
      });
      if (res.titleZh) {
        setExamParsedTitleHint(res.titleZh);
      }
      if (res.questions && res.questions.length > 0) {
        return convertAssignmentQuestionsToDrafts(res.questions);
      }
      const fallbackDrafts = parseExamQuestionsDraft(res.descriptionZh || "", examFile.name);
      if (fallbackDrafts.length > 0) {
        return fallbackDrafts;
      }
      return [
        {
          id: "q-draft-1",
          type: "problem_solving",
          points: Math.max(10, Number(formMaxScore) || 100),
          prompt: res.descriptionZh || `请完成《${examFile.name}》中的全部题目并写明步骤。`,
          answerKey: "",
        },
      ];
    }

    const sourceText = examPasteText.trim() || formDesc.trim();
    if (!sourceText) {
      throw new Error("请先在下方粘贴题干文本，或上传试卷文件后再点击「AI 结构化拆题」");
    }

    const drafts = await requestStructuredAIDraft<StructuredQuestionDraft[]>({
      role: "teacher",
      scenario: "teacher_exam_split",
      activeTab: "assignments",
      tabLabel: "作业与拆题",
      userId: currentUserId,
      classId: activeClass.id,
      signal,
      onProgress: setProgressText,
      contextHint: `学科:${activeClass.subject || "综合"} · ${activeClass.gradeLevel || 9}年级 · 期望总分:${formMaxScore || 100}`,
      input: `学科：${activeClass.subject || "综合"}，年级：${activeClass.gradeLevel || 9}，期望总分：${formMaxScore || 100}。\n原始题干如下：\n${sourceText}`,
      parse: (raw) => parseExamQuestionsDraft(raw, sourceText),
    });

    if (drafts.length === 0) {
      throw new Error("未能从文本中识别出有效题目，请检查题干内容后重试");
    }
    return drafts;
  };

  const handleConfirmStructuredQuestions = (drafts: StructuredQuestionDraft[]) => {
    const valid = drafts.filter((q) => q.prompt.trim().length > 0);
    if (valid.length === 0) {
      toast.error("请至少保留 1 道非空题目");
      return;
    }
    const formatted = formatQuestionsToAssignmentDescription(valid);
    setFormDesc((prev) => (prev.trim() ? `${prev.trim()}\n\n${formatted}` : formatted));
    if (!formTitle.trim() && examParsedTitleHint.trim()) {
      setFormTitle(examParsedTitleHint.trim());
    }
    const convertedQuestions = convertDraftsToAssignmentQuestions(
      valid,
      structuredQuestions.map((q) => q.id),
    );
    const mergedQuestions = [...structuredQuestions, ...convertedQuestions];
    setStructuredQuestions(mergedQuestions);
    setStructuredQuestionsExpanded(true);

    const extractedKps = valid.flatMap((q) => q.knowledgePoints ?? []);
    if (extractedKps.length > 0) {
      setDraftKnowledgePoints((prev) => mergeUniqueKnowledgePoints(prev, extractedKps));
    }

    const totalPoints = mergedQuestions.reduce((acc, q) => acc + (Number(q.points) || 0), 0);
    if (totalPoints >= 10) {
      setFormMaxScore(String(totalPoints));
    }
    toast.success(`已将 ${convertedQuestions.length} 道结构化题目写入作业表单（共 ${totalPoints} 分）`);
  };

  const handleGenerateRubricDraft = async ({
    signal,
    setProgressText,
  }: {
    signal: AbortSignal;
    setProgressText: (text: string) => void;
  }): Promise<AssignmentRubricItem[]> => {
    if (!activeClass) {
      throw new Error("请先选择目标班级");
    }
    if (!guardWrite("AI 生成评分量规")) {
      throw new Error("当前为体验沙盒模式，请登录后使用 AI 生成评分量规");
    }
    const maxScoreNum = Math.max(10, Number(formMaxScore) || 100);
    const topic = formTitle.trim() || formDesc.trim().slice(0, 80) || `${activeClass.subject || "学科"}综合练习`;
    const aiConfig = getActiveProviderRequestConfig(loadClientAISettings(currentUserId));

    try {
      const generated = await generateAssignmentAI({
        subject: activeClass.subject || "数学",
        topic,
        gradeLevel: activeClass.gradeLevel || 9,
        maxScore: maxScoreNum,
        provider: aiConfig.provider,
        model: aiConfig.model,
        apiKey: aiConfig.apiKey,
        baseUrl: aiConfig.baseUrl,
      });
      if (generated.rubric && generated.rubric.length > 0) {
        return generated.rubric.map((item) => ({
          criterion: item.criterion,
          maxPoints: Math.max(1, Math.round(Number(item.maxPoints) || 20)),
          description: item.description || "",
        }));
      }
    } catch {
      // 回退到统一流式结构化生成接口
    }

    return requestStructuredAIDraft<AssignmentRubricItem[]>({
      role: "teacher",
      scenario: "teacher_rubric_draft",
      activeTab: "assignments",
      tabLabel: "评分量规",
      userId: currentUserId,
      classId: activeClass.id,
      signal,
      onProgress: setProgressText,
      contextHint: `学科:${activeClass.subject || "综合"} · 作业:${topic} · 总分:${maxScoreNum}`,
      input: `学科：${activeClass.subject || "综合"}，作业标题：${topic}，作业说明：${formDesc.trim().slice(0, 300) || "无"}，总分：${maxScoreNum}。`,
      parse: (raw) => parseRubricDraft(raw, maxScoreNum),
    });
  };

  const handleConfirmRubricDraft = (draft: AssignmentRubricItem[]) => {
    const valid = draft.filter((item) => item.criterion.trim().length > 0);
    if (valid.length === 0) {
      toast.error("请至少保留 1 项评分维度");
      return;
    }
    setFormRubric(valid);
    setRubricExpanded(true);
    const total = valid.reduce((sum, item) => sum + (Number(item.maxPoints) || 0), 0);
    toast.success(`已填充 ${valid.length} 项评分量规（合计 ${total} 分）`);
  };

  const isAssignmentFormDirty = editingAsg
    ? formTitle !== editingAsg.titleZh || formDesc !== (editingAsg.descriptionZh ?? "")
    : Boolean(formTitle.trim() || formDesc.trim() || structuredQuestions.length > 0);

  return (
    <>
      <WorkspacePageView
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        subviewId="assignment-editor"
        entityId={editingAsg?.id}
        subtab={drawerSlot !== "none" ? drawerSlot : undefined}
        data-testid="teacher-assignment-unified-drawer"
        breadcrumbLabel={editingAsg ? "编辑作业活页" : "布置新作业"}
        title={editingAsg ? "编辑作业活页" : "布置新作业"}
        description="默认已预填常用截止时间与满分；可在同屏切换「校本题库」或「AI 试卷解析」直接回填当前表单。"
        isDirty={isAssignmentFormDirty}
        dirtyConfirmTitle="作业表单中有未发布的草稿，确认离开？"
        dirtyConfirmDescription="您正在编辑作业标题、说明或题目内容，离开前系统已保留本地草稿，确认返回作业列表吗？"
      >
        <Paper
          stock="paper"
          seed="teacher-assignment-unified-surface"
          className="flex min-h-[60vh] flex-1 flex-col gap-4 p-5"
        >
          <ScrollCueContainer direction="vertical" className="flex-1 min-h-0" viewportClassName="h-full">
          {/* 待恢复本地草稿提示横幅（未处理前暂停自动覆盖） */}
          {pendingAssignmentDraft ? (
            <Paper
              stock="slip"
              edge="cut"
              tilt={false}
              seed="assignment-draft-recovery-banner"
              data-testid="assignment-draft-recovery-banner"
              className="mt-4 flex flex-wrap items-center justify-between gap-3 border-ink-you/40 p-3"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="font-hand text-sm font-bold text-ink">
                  {tn("asgEditor.localDraftDetected", "检测到当前班级未提交的本地草稿")}
                  {formatDraftTimeLabel(pendingAssignmentDraft.savedAt)
                    ? tn("asgEditor.savedAt", "（保存于 {time}）", {
                        time: formatDraftTimeLabel(pendingAssignmentDraft.savedAt),
                      })
                    : ""}
                </p>
                <p className="text-xs text-ink-muted">
                  {tn(
                    "asgEditor.draftBannerDesc",
                    "横幅未处理前已暂停自动覆盖，请先恢复草稿或忽略清除后再继续编辑。",
                  )}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  data-testid="assignment-draft-restore-btn"
                  onClick={restoreAssignmentDraft}
                >
                  <RotateCcw className="size-3.5" />
                  <span>{tn("asgEditor.restoreDraft", "恢复草稿")}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="assignment-draft-discard-btn"
                  onClick={discardAssignmentDraft}
                >
                  {tn("asgEditor.discardDraft", "忽略并清除")}
                </Button>
              </div>
            </Paper>
          ) : null}

          {/* 同屏辅助插槽切换条 */}
          <div className="mt-4 flex flex-wrap items-center gap-2 border-b border-line-soft pb-3">
            <Button
              type="button"
              size="sm"
              variant={drawerSlot === "none" ? "default" : "outline"}
              data-testid="assignment-slot-tab-none"
              onClick={() => handleSwitchDrawerSlot("none")}
            >
              <span>{tn("asgEditor.slotNone", "仅表单编写")}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={drawerSlot === "bank" ? "default" : "outline"}
              data-testid="assignment-slot-tab-bank"
              onClick={() => handleSwitchDrawerSlot("bank")}
            >
              <BookOpenCheck className="size-3.5" />
              <span>{tn("asgEditor.slotBank", "校本题库选题")}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={drawerSlot === "exam" ? "default" : "outline"}
              data-testid="assignment-slot-tab-exam"
              onClick={() => handleSwitchDrawerSlot("exam")}
            >
              <FileUp className="size-3.5" />
              <span>{tn("asgEditor.slotExam", "AI 试卷解析")}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={drawerSlot === "reuse" ? "default" : "outline"}
              data-testid="assignment-slot-tab-reuse"
              onClick={() => handleSwitchDrawerSlot("reuse")}
            >
              <Copy className="size-3.5" />
              <span>{tn("asgEditor.slotReuse", "复用/克隆历史作业")}</span>
            </Button>
          </div>

          <div
            className={
              drawerSlot === "none"
                ? "mt-4 grid grid-cols-1 gap-4"
                : "mt-4 grid grid-cols-1 gap-5 lg:grid-cols-12"
            }
          >
            {/* 左侧主表单 */}
            <div className={drawerSlot === "none" ? "space-y-4" : "space-y-4 lg:col-span-7"}>
              <div className="grid gap-1.5">
                <Label htmlFor="asg-title">{tn("asgEditor.titleLabel", "作业标题")}</Label>
                <Input
                  id="asg-title"
                  data-testid="assignment-title-input"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder={tn("asgEditor.titlePlaceholder", "例如：第 22 章 二次函数顶点式分层练习")}
                />
              </div>

              <div className="grid gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="asg-desc">{tn("asgEditor.descLabel", "作业要求与题目说明")}</Label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="assignment-ai-split-questions-btn"
                      onClick={() => setQuestionDraftNonce((n) => n + 1)}
                    >
                      <Sparkles className="size-3.5 text-marker" />
                      <span>{tn("asgEditor.aiSplitBtn", "AI 结构化拆题")}</span>
                    </Button>
                  </div>
                </div>

                <Textarea
                  id="asg-desc"
                  data-testid="assignment-desc-input"
                  rows={6}
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  placeholder={tn(
                    "asgEditor.descPlaceholder",
                    "填写解题步骤要求、直接粘贴题干点击「AI 结构化拆题」...",
                  )}
                />

                {extractSubjectToolBlocks(formDesc).length > 0 ? (
                  <div
                    className="space-y-2 pt-1"
                    data-testid="assignment-embedded-subject-tools"
                  >
                    <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                      <Wrench className="size-3.5 text-ink-you" />
                      <span>{tn("asgEditor.legacyToolBlocks", "历史作业教具块（只读兼容展示）")}</span>
                    </span>
                    <SubjectToolContentRenderer
                      content={formDesc}
                      subject={activeClass?.subject}
                      mode="readonly"
                      toolsOnly
                      onRemoveBlock={(match: SubjectToolBlockMatch) => {
                        setFormDesc(removeSubjectToolBlockAt(formDesc, match));
                        toast.info("已移除作业中的历史教具块");
                      }}
                    />
                  </div>
                ) : null}

                {/* 原位结构化拆题草稿区 */}
                <InlineStructuredDraftShell<StructuredQuestionDraft[]>
                  title={tn("asgEditor.aiDraftTitle", "AI 结构化拆题草稿")}
                  description={tn(
                    "asgEditor.aiDraftDesc",
                    "逐题微调题型、分值、题干与参考答案，确认后一键写入作业表单",
                  )}
                  triggerLabel={tn("asgEditor.aiSplitBtn", "AI 结构化拆题")}
                  confirmLabel={tn("asgEditor.aiDraftConfirm", "确认写入作业")}
                  loadingLabel={tn("asgEditor.aiDraftLoading", "正在将试卷/题干拆解为结构化题目草稿...")}
                  seed="assignment-question-split-draft"
                  testIdPrefix="assignment-question-draft"
                  hideTriggerWhenIdle
                  externalTriggerNonce={questionDraftNonce}
                  onGenerate={handleGenerateStructuredQuestionsDraft}
                  onConfirm={handleConfirmStructuredQuestions}
                  renderDraft={(questions, updateQuestions) => (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between text-xs text-ink-muted">
                        <span>
                          共拆出 {questions.length} 题 · 合计{" "}
                          {questions.reduce((acc, q) => acc + (Number(q.points) || 0), 0)} 分
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            updateQuestions((prev) => [
                              ...prev,
                              {
                                id: `q-draft-${prev.length + 1}-${Date.now()}`,
                                type: "short_answer",
                                points: 10,
                                prompt: "",
                                answerKey: "",
                              },
                            ])
                          }
                        >
                          <Plus className="size-3.5" />
                          <span>新增一题</span>
                        </Button>
                      </div>
                      <ScrollCueContainer direction="vertical" viewportClassName="max-h-72 space-y-2 pr-1">
                        {questions.map((q, idx) => (
                          <Paper
                            key={q.id}
                            stock="paper"
                            edge="cut"
                            tilt={false}
                            seed={`q-draft-card-${idx}`}
                            className="space-y-2 p-2.5"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant="outline" className="text-xs">
                                第 {idx + 1} 题
                              </Badge>
                              <Select
                                value={q.type}
                                onValueChange={(v) =>
                                  updateQuestions((prev) =>
                                    prev.map((item, i) =>
                                      i === idx
                                        ? { ...item, type: v as StructuredQuestionType }
                                        : item,
                                    ),
                                  )
                                }
                              >
                                <SelectTrigger className="h-8 w-28 text-xs">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {(Object.keys(QUESTION_TYPE_LABELS) as StructuredQuestionType[]).map(
                                    (t) => (
                                      <SelectItem key={t} value={t}>
                                        {QUESTION_TYPE_LABELS[t]}
                                      </SelectItem>
                                    ),
                                  )}
                                </SelectContent>
                              </Select>
                              <div className="flex items-center gap-1">
                                <Input
                                  type="number"
                                  min={1}
                                  max={200}
                                  value={q.points}
                                  aria-label={`第 ${idx + 1} 题分值`}
                                  onChange={(e) =>
                                    updateQuestions((prev) =>
                                      prev.map((item, i) =>
                                        i === idx
                                          ? { ...item, points: Math.max(1, Number(e.target.value) || 1) }
                                          : item,
                                      ),
                                    )
                                  }
                                  className="h-8 w-16 text-right font-mono text-xs tabular-nums"
                                />
                                <span className="text-xs text-ink-muted">分</span>
                              </div>
                              {questions.length > 1 ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  aria-label="移除该草稿题"
                                  className="ml-auto h-7 px-2 text-ink-muted hover:text-red"
                                  onClick={() =>
                                    updateQuestions((prev) => prev.filter((_, i) => i !== idx))
                                  }
                                >
                                  <Trash2 className="size-3.5" />
                                </Button>
                              ) : null}
                            </div>
                            <Textarea
                              rows={2}
                              value={q.prompt}
                              placeholder="题干内容..."
                              onChange={(e) =>
                                updateQuestions((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, prompt: e.target.value } : item,
                                  ),
                                )
                              }
                              className="text-xs"
                            />
                            <Input
                              value={q.answerKey}
                              placeholder="参考答案或评分要点（选填）"
                              onChange={(e) =>
                                updateQuestions((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, answerKey: e.target.value } : item,
                                  ),
                                )
                              }
                              className="h-8 text-xs"
                            />
                          </Paper>
                        ))}
                      </ScrollCueContainer>
                    </div>
                  )}
                />

                {/* 轻量化结构化题目核对与快速微调面板 */}
                {structuredQuestions.length > 0 || draftKnowledgePoints.length > 0 ? (
                  <div
                    data-testid="assignment-structured-questions-panel"
                    className="mt-1 space-y-2.5 rounded-sm border border-line-soft bg-paper-shade/40 p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        data-testid="assignment-structured-questions-toggle"
                        onClick={() => setStructuredQuestionsExpanded((prev) => !prev)}
                        className="h-auto flex-1 items-center justify-between gap-2 p-0 text-left font-normal whitespace-normal hover:bg-transparent"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-hand text-sm font-bold text-ink">
                            已关联结构化题目
                          </span>
                          <Badge variant="outline" className="tabular-nums text-xs">
                            {structuredQuestions.length} 题 · 共 {structuredQuestionsTotalPoints} 分
                          </Badge>
                          {structuredQuestionTypeDistribution.map(([label, count]) => (
                            <Badge key={label} variant="secondary" className="tabular-nums text-xs">
                              {label} {count}
                            </Badge>
                          ))}
                        </div>
                        <ChevronDown
                          className={`size-4 shrink-0 text-ink-muted transition-transform ${structuredQuestionsExpanded ? "rotate-180" : ""}`}
                        />
                      </Button>
                      {structuredQuestions.length > 0 ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          data-testid="assignment-structured-questions-clear-btn"
                          className="h-7 px-2 text-xs text-ink-muted hover:text-red"
                          onClick={() => {
                            setStructuredQuestions([]);
                            toast.info("已清空已关联的结构化题目");
                          }}
                        >
                          <Trash2 className="size-3.5" />
                          <span>一键清空</span>
                        </Button>
                      ) : null}
                    </div>

                    <Collapsible
                      open={structuredQuestionsExpanded}
                      onOpenChange={setStructuredQuestionsExpanded}
                    >
                      <CollapsibleContent className="space-y-2.5 border-t border-line-soft pt-2.5">
                        {draftKnowledgePoints.length > 0 ? (
                          <div
                            data-testid="assignment-structured-knowledge-points"
                            className="flex flex-wrap items-center gap-1.5"
                          >
                            <span className="text-xs text-ink-muted">关联知识点：</span>
                            {draftKnowledgePoints.map((kp) => (
                              <Badge
                                key={kp}
                                variant="secondary"
                                className="flex items-center gap-1 text-xs"
                              >
                                <span>{kp}</span>
                                <button
                                  type="button"
                                  aria-label={`移除知识点 ${kp}`}
                                  className="ml-0.5 text-ink-muted transition-[color,transform] hover:text-red active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100"
                                  onClick={() =>
                                    setDraftKnowledgePoints((prev) =>
                                      prev.filter((item) => item !== kp),
                                    )
                                  }
                                >
                                  <X className="size-3" />
                                </button>
                              </Badge>
                            ))}
                          </div>
                        ) : null}

                        {structuredQuestions.length > 0 ? (
                          <ScrollCueContainer
                            direction="vertical"
                            viewportClassName="max-h-60 space-y-1.5 pr-1"
                          >
                            {structuredQuestions.map((q, idx) => (
                              <div
                                key={q.id || `sq-${idx}`}
                                data-testid={`assignment-structured-question-item-${idx}`}
                                className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper px-2.5 py-2"
                              >
                                <Badge variant="outline" className="shrink-0 tabular-nums text-xs">
                                  #{idx + 1}
                                </Badge>
                                <Badge variant="secondary" className="shrink-0 text-xs">
                                  {formatAssignmentQuestionTypeLabel(q.type)}
                                </Badge>
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-xs font-medium text-ink">
                                    {q.prompt}
                                  </p>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                                    {Array.isArray(q.options) && q.options.length > 0 ? (
                                      <span>{q.options.length} 个选项</span>
                                    ) : null}
                                    {q.answerKey ? (
                                      <span className="truncate">答案：{q.answerKey}</span>
                                    ) : null}
                                  </div>
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                  <Input
                                    type="number"
                                    min={1}
                                    max={200}
                                    value={q.points}
                                    aria-label={`结构化第 ${idx + 1} 题分值`}
                                    data-testid={`structured-question-points-${idx}`}
                                    onChange={(e) => {
                                      const nextPoints = Math.max(1, Number(e.target.value) || 1);
                                      setStructuredQuestions((prev) =>
                                        prev.map((item, i) =>
                                          i === idx ? { ...item, points: nextPoints } : item,
                                        ),
                                      );
                                    }}
                                    className="h-7 w-16 text-right font-mono text-xs tabular-nums"
                                  />
                                  <span className="text-xs text-ink-muted">分</span>
                                </div>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  aria-label={`移除第 ${idx + 1} 题`}
                                  data-testid={`structured-question-remove-${idx}`}
                                  className="h-7 shrink-0 px-1.5 text-ink-muted hover:text-red"
                                  onClick={() =>
                                    setStructuredQuestions((prev) =>
                                      prev.filter((_, i) => i !== idx),
                                    )
                                  }
                                >
                                  <Trash2 className="size-3.5" />
                                </Button>
                              </div>
                            ))}
                          </ScrollCueContainer>
                        ) : (
                          <p className="text-xs text-ink-muted">
                            当前暂无结构化题目，可通过「AI 结构化拆题」或「校本题库」导入。
                          </p>
                        )}
                      </CollapsibleContent>
                    </Collapsible>
                  </div>
                ) : null}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="asg-due">截止时间</Label>
                  <Input
                    id="asg-due"
                    data-testid="assignment-due-input"
                    type="datetime-local"
                    value={formDueAt}
                    onChange={(e) => setFormDueAt(e.target.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="asg-publish-at">定时发布时间（选填）</Label>
                  <Input
                    id="asg-publish-at"
                    data-testid="assignment-publish-at-input"
                    type="datetime-local"
                    value={formPublishAt}
                    onChange={(e) => setFormPublishAt(e.target.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label>作业类型</Label>
                  <Select
                    value={formAssignmentType}
                    onValueChange={(v) => setFormAssignmentType(v as AssignmentCategory)}
                  >
                    <SelectTrigger data-testid="assignment-type-select">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="homework">课后作业</SelectItem>
                      <SelectItem value="quiz">随堂测验</SelectItem>
                      <SelectItem value="midterm">期中考试</SelectItem>
                      <SelectItem value="final">期末考试</SelectItem>
                      <SelectItem value="participation">课堂参与</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="asg-max">满分</Label>
                  <Input
                    id="asg-max"
                    data-testid="assignment-max-score-input"
                    type="number"
                    value={formMaxScore}
                    onChange={(e) => setFormMaxScore(e.target.value)}
                  />
                </div>
                <div className="grid gap-1.5 sm:col-span-2">
                  <Label>状态</Label>
                  <Select
                    value={formStatus}
                    onValueChange={(v) => setFormStatus(v as "draft" | "published" | "closed")}
                  >
                    <SelectTrigger data-testid="assignment-status-select">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="published">立即发布</SelectItem>
                      <SelectItem value="draft">保存草稿</SelectItem>
                      <SelectItem value="closed">已截止</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* 仅新建模式且任教多个班级时展示：同步发布至其他平行班 */}
              {!editingAsg && assignableClasses.length > 1 ? (
                <div
                  data-testid="assignment-multi-class-selector"
                  className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-hand text-sm font-bold text-ink">
                        同步发布至其他平行班
                      </span>
                      <Badge variant="outline" className="tabular-nums text-xs">
                        共 {extraTargetClassIds.length + 1} 个班
                      </Badge>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="assignment-multi-class-toggle-all-btn"
                      onClick={() => {
                        const allIds = assignableClasses.map((cls) => cls.id);
                        const allSelected =
                          extraTargetClassIds.length === Math.max(0, assignableClasses.length - 1);
                        setSelectedTargetClassIds(
                          allSelected
                            ? activeClass?.id
                              ? [activeClass.id]
                              : []
                            : allIds,
                        );
                      }}
                    >
                      {extraTargetClassIds.length === Math.max(0, assignableClasses.length - 1)
                        ? "仅当前班"
                        : "全选平行班"}
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {assignableClasses.map((cls) => {
                      const isPrimary = cls.id === activeClass?.id;
                      const checked = isPrimary || selectedTargetClassIds.includes(cls.id);
                      return (
                        <label
                          key={cls.id}
                          className="flex cursor-pointer items-center gap-1.5 rounded-sm border border-line-soft bg-paper px-2.5 py-1.5 text-xs text-ink"
                        >
                          <Checkbox
                            data-testid={`assignment-target-class-${cls.id}`}
                            checked={checked}
                            disabled={isPrimary}
                            onCheckedChange={(val) => {
                              if (isPrimary) return;
                              setSelectedTargetClassIds((prev) =>
                                val === true
                                  ? prev.includes(cls.id)
                                    ? prev
                                    : [...prev, cls.id]
                                  : prev.filter((id) => id !== cls.id),
                              );
                            }}
                          />
                          <span>{cls.className}</span>
                          {isPrimary ? (
                            <Badge variant="secondary" className="text-xs">
                              当前主班
                            </Badge>
                          ) : null}
                        </label>
                      );
                    })}
                  </div>
                  {extraTargetClassIds.length > 0 ? (
                    <p
                      data-testid="assignment-multi-class-targeting-note"
                      className="text-xs text-ink-muted"
                    >
                      提示：分层学习小组或指定学生定向仅应用于当前主班（{activeClass?.className}），其余同步目标班将默认面向全班学生发布。
                    </p>
                  ) : null}
                </div>
              ) : null}

              {/* 作业公开答疑评论开关 */}
              <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2">
                <Checkbox
                  id="asg-allow-comments"
                  data-testid="asg-allow-comments-checkbox"
                  checked={formAllowComments}
                  onCheckedChange={(checked) => setFormAllowComments(checked === true)}
                />
                <Label htmlFor="asg-allow-comments" className="cursor-pointer text-sm text-ink">
                  允许学生在作业下方发起公开答疑评论（提交私密沟通默认始终可用）
                </Label>
              </div>

              {/* 可折叠高级评分量规区域 + AI 生成评分量规 */}
              <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    data-testid="assignment-rubric-toggle"
                    onClick={() => setRubricExpanded((prev) => !prev)}
                    className="h-auto flex-1 items-center justify-between gap-2 p-0 text-left font-normal whitespace-normal hover:bg-transparent"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-hand text-sm font-bold text-ink">
                        高级评分量规（Rubric）
                      </span>
                      <Badge variant="outline" className="tabular-nums text-xs">
                        {formRubric.length} 项 · 共 {rubricTotalPoints} 分
                      </Badge>
                    </div>
                    <ChevronDown
                      className={`size-4 text-ink-muted transition-transform ${rubricExpanded ? "rotate-180" : ""}`}
                    />
                  </Button>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Suspense fallback={null}>
                      <LazyRubricTemplatePickerPopover
                        defaultSubjectCode={activeClass?.subject || "general"}
                        refreshNonce={rubricTemplatesRefreshNonce}
                        onSelectTemplate={handleRequestSelectRubricTemplate}
                        trigger={
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid="assignment-rubric-import-btn"
                          >
                            <FolderOpen className="size-3.5" />
                            <span>从模板库导入</span>
                          </Button>
                        }
                      />
                    </Suspense>
                    <Suspense fallback={null}>
                      <LazySaveRubricTemplatePopover
                        mode="from-form"
                        items={formRubric}
                        defaultTitle={formTitle}
                        defaultSubjectCode={activeClass?.subject || "general"}
                        defaultGradeLevel={activeClass?.gradeLevel ?? null}
                        guardWrite={guardWrite}
                        onBeforeOpen={() => {
                          const validation = validateRubricItemsClient(formRubric);
                          if (!validation.ok) {
                            toast.error(validation.error);
                            setRubricExpanded(true);
                            return false;
                          }
                          return true;
                        }}
                        onSaved={() => onRubricTemplateSaved?.()}
                        trigger={
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid="assignment-rubric-save-template-btn"
                          >
                            <BookmarkPlus className="size-3.5" />
                            <span>存为模板</span>
                          </Button>
                        }
                      />
                    </Suspense>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="assignment-ai-rubric-btn"
                      onClick={() => {
                        setRubricExpanded(true);
                        setRubricDraftNonce((n) => n + 1);
                      }}
                    >
                      <Sparkles className="size-3.5 text-marker" />
                      <span>AI 生成评分量规</span>
                    </Button>
                  </div>
                </div>

                {importedRubricNoticePoints !== null &&
                rubricTotalPoints > 0 &&
                rubricTotalPoints !== (Number(formMaxScore) || 0) ? (
                  <div
                    data-testid="rubric-sync-max-score-banner"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line bg-paper px-2.5 py-2 text-xs text-ink-soft"
                  >
                    <span>
                      当前量规总分（<strong className="text-ink tabular-nums">{rubricTotalPoints}</strong>{" "}
                      分）与作业满分（<strong className="text-ink tabular-nums">{formMaxScore || 100}</strong>{" "}
                      分）不一致。
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      data-testid="rubric-sync-max-score-btn"
                      onClick={() => {
                        setFormMaxScore(String(rubricTotalPoints));
                        setImportedRubricNoticePoints(null);
                        toast.success(`已将作业满分同步为 ${rubricTotalPoints} 分`);
                      }}
                    >
                      一键同步作业满分（{rubricTotalPoints} 分）
                    </Button>
                  </div>
                ) : null}

                <InlineStructuredDraftShell<AssignmentRubricItem[]>
                  title="AI 评分量规（Rubric）草稿"
                  description="可微调各评分维度、分值与细则，确认后直接填充至下方量规"
                  triggerLabel="AI 生成评分量规"
                  confirmLabel="确认填充量规"
                  loadingLabel="正在结合学科与题干生成评分量规草稿..."
                  seed="assignment-rubric-draft"
                  testIdPrefix="assignment-rubric-draft"
                  hideTriggerWhenIdle
                  externalTriggerNonce={rubricDraftNonce}
                  onGenerate={handleGenerateRubricDraft}
                  onConfirm={handleConfirmRubricDraft}
                  renderDraft={(items, updateItems) => (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs text-ink-muted">
                        <span>
                          合计 {items.reduce((sum, r) => sum + (Number(r.maxPoints) || 0), 0)} 分（目标满分 {formMaxScore || 100}）
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            updateItems((prev) => [
                              ...prev,
                              { criterion: `维度 ${prev.length + 1}`, maxPoints: 20, description: "" },
                            ])
                          }
                        >
                          <Plus className="size-3.5" />
                          <span>加一项</span>
                        </Button>
                      </div>
                      {items.map((item, idx) => (
                        <Paper
                          key={`rubric-draft-${idx}`}
                          stock="paper"
                          edge="cut"
                          tilt={false}
                          seed={`rubric-draft-item-${idx}`}
                          className="space-y-1.5 p-2.5"
                        >
                          <div className="flex items-center gap-2">
                            <Input
                              value={item.criterion}
                              placeholder="评分维度名称"
                              onChange={(e) =>
                                updateItems((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, criterion: e.target.value } : r,
                                  ),
                                )
                              }
                              className="h-8 flex-1 text-xs"
                            />
                            <Input
                              type="number"
                              min={1}
                              max={200}
                              value={item.maxPoints}
                              onChange={(e) =>
                                updateItems((prev) =>
                                  prev.map((r, i) =>
                                    i === idx
                                      ? { ...r, maxPoints: Math.max(1, Number(e.target.value) || 1) }
                                      : r,
                                  ),
                                )
                              }
                              className="h-8 w-20 text-right font-mono text-xs tabular-nums"
                            />
                            {items.length > 1 ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                aria-label="移除该维度草稿"
                                className="h-7 px-2 text-ink-muted hover:text-red"
                                onClick={() =>
                                  updateItems((prev) => prev.filter((_, i) => i !== idx))
                                }
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            ) : null}
                          </div>
                          <Input
                            value={item.description}
                            placeholder="评分细则说明..."
                            onChange={(e) =>
                              updateItems((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, description: e.target.value } : r,
                                ),
                              )
                            }
                            className="h-8 text-xs"
                          />
                        </Paper>
                      ))}
                    </div>
                  )}
                />

                <Collapsible open={rubricExpanded} onOpenChange={setRubricExpanded}>
                  <CollapsibleContent className="mt-1 space-y-2 border-t border-line-soft pt-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-ink-muted">
                        自定义各维度名称、分值、细则及可选多档位评分标准，批改时支持逐项打分
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setFormRubric((prev) => [
                            ...prev,
                            { criterion: `评分维度 ${prev.length + 1}`, maxPoints: 20, description: "" },
                          ])
                        }
                      >
                        <Plus className="size-3.5" />
                        <span>加一项</span>
                      </Button>
                    </div>
                    <RubricItemsEditor
                      items={formRubric}
                      onChange={setFormRubric}
                      testIdPrefix="assignment-form-rubric"
                    />
                  </CollapsibleContent>
                </Collapsible>
              </div>

              {/* 可折叠高级发布配置（放分策略 / 定向对象 / 教材章节 / 迟交与附件） */}
              <div className="space-y-3 rounded-sm border border-line-soft bg-paper-shade/40 p-3">
                <Button
                  type="button"
                  variant="ghost"
                  data-testid="assignment-advanced-config-toggle"
                  onClick={() => setAdvancedConfigExpanded((prev) => !prev)}
                  className="h-auto w-full items-center justify-between gap-2 p-0 text-left font-normal whitespace-normal hover:bg-transparent"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-hand text-sm font-bold text-ink">
                      高级发布配置（放分 / 定向 / 教材 / 迟交）
                    </span>
                    <Badge variant="outline" className="text-xs">
                      {gradeReleasePolicy === "manual" ? "手动放分" : "批改即公开"} ·{" "}
                      {targetMode === "groups"
                        ? `小组定向(${selectedTargetGroupIds.length})`
                        : targetMode === "students"
                          ? `学生定向(${selectedTargetStudentIds.length})`
                          : "全班发布"}
                    </Badge>
                  </div>
                  <ChevronDown
                    className={`size-4 text-ink-muted transition-transform ${advancedConfigExpanded ? "rotate-180" : ""}`}
                  />
                </Button>

                <Collapsible open={advancedConfigExpanded} onOpenChange={setAdvancedConfigExpanded}>
                  <CollapsibleContent className="space-y-3 border-t border-line-soft pt-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="grid gap-1.5">
                        <Label className="text-xs">成绩放分策略</Label>
                        <Select
                          value={gradeReleasePolicy}
                          onValueChange={(v) => setGradeReleasePolicy(v as GradeReleasePolicy)}
                        >
                          <SelectTrigger
                            className="h-8 text-xs"
                            data-testid="assignment-grade-release-select"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="immediate">批改后立即对学生公开</SelectItem>
                            <SelectItem value="manual">教师统一审核后手动放分</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="grid gap-1.5">
                        <Label className="text-xs">布置对象范围</Label>
                        <Select
                          value={targetMode}
                          onValueChange={(v) => setTargetMode(v as AssignmentTargetMode)}
                        >
                          <SelectTrigger
                            className="h-8 text-xs"
                            data-testid="assignment-target-mode-select"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">全班学生</SelectItem>
                            <SelectItem value="groups">按学习小组定向</SelectItem>
                            <SelectItem value="students">按指定学生定向</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    {targetMode === "groups" ? (
                      <div className="space-y-1.5 rounded-sm border border-line-soft/70 bg-paper/65 p-2.5">
                        <p className="text-xs font-medium text-ink">
                          选择目标学习小组（已选 {selectedTargetGroupIds.length}）
                        </p>
                        {classStudyGroups.length === 0 ? (
                          <p className="text-xs text-ink-muted">当前班级暂无学习小组</p>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {classStudyGroups.map((group) => {
                              const checked = selectedTargetGroupIds.includes(group.id);
                              return (
                                <label
                                  key={group.id}
                                  className="flex cursor-pointer items-center gap-1.5 rounded-sm border border-line-soft bg-paper px-2 py-1 text-xs text-ink"
                                >
                                  <Checkbox
                                    checked={checked}
                                    onCheckedChange={(val) =>
                                      setSelectedTargetGroupIds((prev) =>
                                        val === true
                                          ? prev.includes(group.id)
                                            ? prev
                                            : [...prev, group.id]
                                          : prev.filter((id) => id !== group.id),
                                      )
                                    }
                                  />
                                  <span>{group.name}</span>
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ) : null}

                    {targetMode === "students" ? (
                      <div className="space-y-1.5 rounded-sm border border-line-soft/70 bg-paper/65 p-2.5">
                        <p className="text-xs font-medium text-ink">
                          选择定向学生（已选 {selectedTargetStudentIds.length}）
                        </p>
                        {classStudents.length === 0 ? (
                          <p className="text-xs text-ink-muted">当前班级暂无可选学生名单</p>
                        ) : (
                          <ScrollCueContainer direction="vertical" viewportClassName="flex max-h-32 flex-wrap gap-2">
                            {classStudents.map((stu) => {
                              const checked = selectedTargetStudentIds.includes(stu.studentId);
                              return (
                                <label
                                  key={stu.studentId}
                                  className="flex cursor-pointer items-center gap-1.5 rounded-sm border border-line-soft bg-paper px-2 py-1 text-xs text-ink"
                                >
                                  <Checkbox
                                    checked={checked}
                                    onCheckedChange={(val) =>
                                      setSelectedTargetStudentIds((prev) =>
                                        val === true
                                          ? prev.includes(stu.studentId)
                                            ? prev
                                            : [...prev, stu.studentId]
                                          : prev.filter((id) => id !== stu.studentId),
                                      )
                                    }
                                  />
                                  <span>{stu.displayName}</span>
                                </label>
                              );
                            })}
                          </ScrollCueContainer>
                        )}
                      </div>
                    ) : null}

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="grid gap-1.5">
                        <Label htmlFor="asg-title-en" className="text-xs">
                          英文标题（选填）
                        </Label>
                        <Input
                          id="asg-title-en"
                          data-testid="assignment-title-en-input"
                          className="h-8 text-xs"
                          value={formTitleEn}
                          onChange={(e) => setFormTitleEn(e.target.value)}
                          placeholder="Optional English title"
                        />
                      </div>
                      <div className="grid gap-1.5">
                        <Label htmlFor="asg-desc-en" className="text-xs">
                          英文说明（选填）
                        </Label>
                        <Input
                          id="asg-desc-en"
                          data-testid="assignment-desc-en-input"
                          className="h-8 text-xs"
                          value={formDescEn}
                          onChange={(e) => setFormDescEn(e.target.value)}
                          placeholder="Optional English instructions"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="grid gap-1.5">
                        <Label className="text-xs">关联教材（选填）</Label>
                        <Select
                          value={textbookId || "__none__"}
                          onValueChange={(v) => {
                            const nextId = v === "__none__" ? "" : v;
                            setTextbookId(nextId);
                            if (nextId !== textbookId) {
                              setChapterId("");
                            }
                          }}
                        >
                          <SelectTrigger
                            className="h-8 text-xs"
                            data-testid="assignment-textbook-select"
                          >
                            <SelectValue placeholder="不关联教材" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__none__">不关联教材</SelectItem>
                            {textbooks.map((tb) => (
                              <SelectItem key={tb.id} value={tb.id}>
                                {tb.titleZh}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="grid gap-1.5">
                        <Label className="text-xs">关联章节（选填）</Label>
                        <Select
                          value={chapterId || "__none__"}
                          disabled={!textbookId}
                          onValueChange={(v) => setChapterId(v === "__none__" ? "" : v)}
                        >
                          <SelectTrigger
                            className="h-8 text-xs"
                            data-testid="assignment-chapter-select"
                          >
                            <SelectValue placeholder="不关联具体章节" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__none__">不关联具体章节</SelectItem>
                            {textbookChapters.map((ch) => (
                              <SelectItem key={ch.id} value={ch.id}>
                                {formatTextbookChapterOptionLabel(ch)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="grid gap-1.5">
                        <Label htmlFor="asg-late-window" className="text-xs">
                          迟交宽限（分钟）
                        </Label>
                        <Input
                          id="asg-late-window"
                          type="number"
                          min={0}
                          value={lateWindowMinutes}
                          onChange={(e) =>
                            setLateWindowMinutes(Math.max(0, Number(e.target.value) || 0))
                          }
                          className="h-8 text-xs tabular-nums"
                        />
                      </div>
                      <div className="grid gap-1.5">
                        <Label htmlFor="asg-late-deduct" className="text-xs">
                          迟交扣分比例（%）
                        </Label>
                        <Input
                          id="asg-late-deduct"
                          type="number"
                          min={0}
                          max={100}
                          value={lateDeductPercent}
                          onChange={(e) =>
                            setLateDeductPercent(
                              Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                            )
                          }
                          className="h-8 text-xs tabular-nums"
                        />
                      </div>
                      <div className="grid gap-1.5">
                        <Label htmlFor="asg-time-grace" className="text-xs">
                          限时交卷宽限（秒）
                        </Label>
                        <Input
                          id="asg-time-grace"
                          type="number"
                          min={0}
                          value={timeLimitGraceSeconds}
                          onChange={(e) =>
                            setTimeLimitGraceSeconds(Math.max(0, Number(e.target.value) || 0))
                          }
                          className="h-8 text-xs tabular-nums"
                        />
                      </div>
                    </div>

                    {attachmentKey ? (
                      <div
                        className="flex items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper/70 px-2.5 py-1.5 text-xs"
                        data-testid="assignment-existing-attachment-bar"
                      >
                        <span className="truncate text-ink">
                          已关联附件：{attachmentKey.split("/").pop() || attachmentKey}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 gap-1 px-2 text-xs"
                            data-testid="assignment-existing-attachment-preview-btn"
                            onClick={() => setAttachmentPreviewOpen(true)}
                          >
                            <Eye className="size-3" />
                            <span>站内预览</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2 text-xs text-red"
                            onClick={() => setAttachmentKey("")}
                          >
                            移除附件
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </CollapsibleContent>
                </Collapsible>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3">
                <span className="text-xs text-ink-muted" data-testid="assignment-draft-status">
                  {pendingAssignmentDraft
                    ? "存在未处理草稿，自动保存已暂停"
                    : assignmentDraftSavedAt
                      ? `本地草稿已自动保存（${formatDraftTimeLabel(assignmentDraftSavedAt)}）`
                      : "编辑内容将自动按班级暂存本地草稿"}
                </span>
                <div className="flex items-center gap-2">
                  <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>
                    取消
                  </Button>
                  <Button
                    type="button"
                    data-testid="assignment-submit-btn"
                    disabled={savingAsg}
                    onClick={() => void handleSaveAssignment()}
                  >
                    {savingAsg ? "保存中..." : editingAsg ? "保存修改" : "保存并发布"}
                  </Button>
                </div>
              </div>
            </div>

            {/* 右侧内置插槽：校本题库 + OER 公共题库双源选题 */}
            {drawerSlot === "bank" ? (
              <Paper
                stock="slip"
                edge="cut"
                rules="none"
                tilt={false}
                seed="assignment-inline-bank-slot"
                data-testid="assignment-slot-bank-panel"
                className="flex flex-col gap-3 p-4 lg:col-span-5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="font-hand text-base font-bold text-ink">
                      双源题库选题（校本 + OER）
                    </p>
                    <p className="text-xs text-ink-muted">
                      融合校本题库与已审批 OER 公共题库，勾选后一键回填作业与知识点
                    </p>
                  </div>
                  <Badge variant="secondary" className="shrink-0 tabular-nums">
                    已选 {selectedBankSummary.total}
                  </Badge>
                </div>

                {/* 来源切换：全部 / 校本题库 / OER 公共题库 */}
                <div
                  className="grid grid-cols-3 gap-1.5"
                  role="tablist"
                  aria-label="题库来源筛选"
                  data-testid="assignment-bank-source-tabs"
                >
                  <Button
                    type="button"
                    size="sm"
                    variant={bankSourceFilter === "all" ? "default" : "outline"}
                    data-testid="assignment-bank-source-all"
                    className="h-8 px-2 text-xs"
                    onClick={() => setBankSourceFilter("all")}
                  >
                    全部 ({unifiedBankQuestions.length})
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={bankSourceFilter === "school" ? "default" : "outline"}
                    data-testid="assignment-bank-source-school"
                    className="h-8 px-2 text-xs"
                    onClick={() => setBankSourceFilter("school")}
                  >
                    <Library className="size-3.5 shrink-0" />
                    <span>校本 ({bankQuestions.length})</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={bankSourceFilter === "oer" ? "default" : "outline"}
                    data-testid="assignment-bank-source-oer"
                    className="h-8 px-2 text-xs"
                    onClick={() => setBankSourceFilter("oer")}
                  >
                    <Globe className="size-3.5 shrink-0" />
                    <span>OER ({oerBankQuestions.length})</span>
                  </Button>
                </div>

                {/* 关键词与多维筛选：学科、难度、题型、章节/知识点 */}
                <div className="space-y-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
                    <Input
                      value={bankSearchQuery}
                      onChange={(e) => setBankSearchQuery(e.target.value)}
                      placeholder="搜索题干、知识点、OER 来源或协议..."
                      data-testid="assignment-bank-search-input"
                      className="h-8 pl-8 text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Select value={bankSubjectFilter} onValueChange={setBankSubjectFilter}>
                      <SelectTrigger
                        className="h-8 text-xs"
                        aria-label="按学科筛选题库"
                        data-testid="assignment-bank-subject-filter"
                      >
                        <SelectValue placeholder="学科" />
                      </SelectTrigger>
                      <SelectContent>
                        {activeClass?.subject ? (
                          <SelectItem value="class">
                            本班学科（{formatOerSubjectLabel(activeClass.subject)}）
                          </SelectItem>
                        ) : null}
                        <SelectItem value="all">全部学科</SelectItem>
                        <SelectItem value="数学">数学</SelectItem>
                        <SelectItem value="语文">语文</SelectItem>
                        <SelectItem value="英语">英语</SelectItem>
                        <SelectItem value="物理">物理</SelectItem>
                        <SelectItem value="化学">化学</SelectItem>
                        <SelectItem value="生物">生物</SelectItem>
                        <SelectItem value="历史">历史</SelectItem>
                        <SelectItem value="地理">地理</SelectItem>
                        <SelectItem value="道德与法治">道德与法治</SelectItem>
                        <SelectItem value="科学">科学</SelectItem>
                      </SelectContent>
                    </Select>

                    <Select value={bankDifficultyFilter} onValueChange={setBankDifficultyFilter}>
                      <SelectTrigger
                        className="h-8 text-xs"
                        aria-label="按难度筛选题库"
                        data-testid="assignment-bank-difficulty-filter"
                      >
                        <SelectValue placeholder="难度" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">全部难度</SelectItem>
                        <SelectItem value="easy">基础（Easy）</SelectItem>
                        <SelectItem value="medium">中等（Medium）</SelectItem>
                        <SelectItem value="hard">挑战（Hard）</SelectItem>
                      </SelectContent>
                    </Select>

                    <Select
                      value={bankQuestionTypeFilter}
                      onValueChange={setBankQuestionTypeFilter}
                    >
                      <SelectTrigger
                        className="h-8 text-xs"
                        aria-label="按题型筛选题库"
                        data-testid="assignment-bank-type-filter"
                      >
                        <SelectValue placeholder="题型" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">全部题型</SelectItem>
                        <SelectItem value="single_choice">单选题</SelectItem>
                        <SelectItem value="multiple_choice">多选题</SelectItem>
                        <SelectItem value="true_false">判断题</SelectItem>
                        <SelectItem value="short_answer">简答题</SelectItem>
                        <SelectItem value="essay">论述题</SelectItem>
                      </SelectContent>
                    </Select>

                    <Select value={bankKnowledgeFilter} onValueChange={setBankKnowledgeFilter}>
                      <SelectTrigger
                        className="h-8 text-xs"
                        aria-label="按章节或知识点筛选题库"
                        data-testid="assignment-bank-knowledge-filter"
                      >
                        <SelectValue placeholder="章节 / 知识点" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">全部章节 / 知识点</SelectItem>
                        {bankKnowledgeOptions.map((kp) => (
                          <SelectItem key={kp} value={kp}>
                            {kp}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {oerLoadWarning ? (
                  <p className="rounded-sm border border-line-soft bg-paper/75 px-2.5 py-1.5 text-xs text-ink-muted">
                    {oerLoadWarning}
                  </p>
                ) : null}

                <ScrollCueContainer
                  direction="vertical"
                  viewportClassName="max-h-80 space-y-2 pr-1"
                >
                  {loadingBank ? (
                    <p className="py-6 text-center text-xs text-ink-muted">
                      正在并行加载校本题库与 OER 公共题库...
                    </p>
                  ) : filteredBankQuestions.length === 0 ? (
                    <Empty seed="qbank-empty">
                      <EmptyHeader>
                        <EmptyMedia doodle="light-bulb" size={56} />
                        <EmptyTitle>
                          {bankSourceFilter === "oer"
                            ? "当前筛选条件下暂无已审批的 OER 题目"
                            : "题库暂无匹配题目"}
                        </EmptyTitle>
                        <EmptyDescription>
                          {bankSourceFilter === "oer"
                            ? "可切换「全部学科」或「校本题库」继续检索，不影响校本题库挑题与回填。"
                            : "可放宽学科/难度筛选，或切换至「AI 试卷解析」导入试卷。"}
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    filteredBankQuestions.map((q) => {
                      const checked = selectedBankIds.includes(q.key);
                      const expanded = Boolean(expandedBankKeys[q.key]);
                      const hasPreviewDetail =
                        q.options.length > 0 ||
                        Boolean(q.answerKey.trim()) ||
                        Boolean(q.explanation.trim());
                      const diffLabel =
                        q.difficulty === "easy"
                          ? "基础"
                          : q.difficulty === "hard"
                            ? "挑战"
                            : "中等";
                      return (
                        <Paper
                          key={q.key}
                          stock="paper"
                          edge="cut"
                          rules="none"
                          tilt={false}
                          seed={`qb-${q.key}`}
                          data-testid={`assignment-bank-item-${q.source}-${q.id}`}
                          className="space-y-2 p-2.5"
                        >
                          <div className="flex items-start justify-between gap-2.5">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1">
                                {q.source === "oer" ? (
                                  <Badge
                                    variant="secondary"
                                    className="px-1.5 py-0 text-xs"
                                    data-testid={`oer-license-badge-${q.id}`}
                                  >
                                    OER · {q.sourceName}
                                    {q.contentLicense ? ` · ${q.contentLicense}` : ""}
                                  </Badge>
                                ) : (
                                  <Badge variant="outline" className="px-1.5 py-0 text-xs">
                                    校本题库
                                  </Badge>
                                )}
                                <Badge variant="outline" className="px-1.5 py-0 text-xs">
                                  {q.subjectLabel}
                                </Badge>
                                <Badge variant="outline" className="px-1.5 py-0 text-xs">
                                  {formatAssignmentQuestionTypeLabel(q.questionType)}
                                </Badge>
                                <Badge variant="outline" className="px-1.5 py-0 text-xs">
                                  {diffLabel} · {q.points}分
                                </Badge>
                              </div>
                              <p className="font-hand text-xs font-bold leading-snug text-ink">
                                {q.stem}
                              </p>
                              {q.knowledgePoints.length > 0 ? (
                                <p className="truncate text-xs text-ink-muted">
                                  知识点：{q.knowledgePoints.slice(0, 3).join(" / ")}
                                </p>
                              ) : null}
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              variant={checked ? "default" : "outline"}
                              className="h-7 shrink-0 px-2 text-xs"
                              onClick={() =>
                                setSelectedBankIds((prev) =>
                                  checked ? prev.filter((id) => id !== q.key) : [...prev, q.key],
                                )
                              }
                            >
                              {checked ? "已选" : "选用"}
                            </Button>
                          </div>

                          {hasPreviewDetail ? (
                            <div className="border-t border-line-soft/70 pt-1.5">
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 text-xs font-medium text-ink-you hover:underline"
                                onClick={() =>
                                  setExpandedBankKeys((prev) => ({
                                    ...prev,
                                    [q.key]: !prev[q.key],
                                  }))
                                }
                              >
                                {expanded ? (
                                  <>
                                    <ChevronUp className="size-3" />
                                    <span>收起选项与解析</span>
                                  </>
                                ) : (
                                  <>
                                    <ChevronDown className="size-3" />
                                    <span>展开选项与解析预览</span>
                                  </>
                                )}
                              </button>
                              {expanded ? (
                                <div className="mt-1.5 space-y-1 rounded-sm bg-paper-shade/40 p-2 text-xs text-ink-soft">
                                  {q.options.length > 0 ? (
                                    <ul className="space-y-0.5 pl-1">
                                      {q.options.map((opt, optIdx) => (
                                        <li key={`${q.key}-opt-${optIdx}`}>{opt}</li>
                                      ))}
                                    </ul>
                                  ) : null}
                                  {q.answerKey.trim() ? (
                                    <p>
                                      <span className="font-bold text-ink">参考答案：</span>
                                      {q.answerKey}
                                    </p>
                                  ) : null}
                                  {q.explanation.trim() ? (
                                    <p className="leading-relaxed">
                                      <span className="font-bold text-ink">题目解析：</span>
                                      {q.explanation}
                                    </p>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </Paper>
                      );
                    })
                  )}
                </ScrollCueContainer>

                {selectedBankSummary.oerCount > 0 ? (
                  <label
                    className="flex cursor-pointer items-center gap-2 rounded-sm border border-line-soft bg-paper/80 px-2.5 py-2 text-xs text-ink"
                    data-testid="assignment-bank-sync-oer-toggle"
                  >
                    <Checkbox
                      checked={syncSelectedOerToSchoolBank}
                      onCheckedChange={(checked) =>
                        setSyncSelectedOerToSchoolBank(Boolean(checked))
                      }
                    />
                    <span>
                      同步沉淀所选 {selectedBankSummary.oerCount} 道 OER 题目至校本题库（供跨班复用）
                    </span>
                  </label>
                ) : null}

                <Button
                  type="button"
                  size="sm"
                  data-testid="assignment-bank-fill-btn"
                  disabled={selectedBankSummary.total === 0 || fillingBankQuestions}
                  onClick={() => void handleFillQuestionsFromBank()}
                >
                  {fillingBankQuestions
                    ? "正在回填并沉淀至校本题库..."
                    : `回填至作业说明与题目区 (${selectedBankSummary.total})`}
                </Button>
              </Paper>
            ) : null}

            {/* 右侧内置插槽：AI 试卷解析与粘贴拆题 */}
            {drawerSlot === "exam" ? (
              <Paper
                stock="slip"
                edge="cut"
                tilt={false}
                seed="assignment-inline-exam-slot"
                data-testid="assignment-slot-exam-panel"
                className="flex flex-col gap-3 p-4 lg:col-span-5"
              >
                <div>
                  <p className="font-hand text-base font-bold text-ink">AI 试卷解析与结构化拆题</p>
                  <p className="text-xs text-ink-muted">
                    上传试卷文件或直接粘贴题干，AI 将在左侧编辑区生成可逐题微调的结构化草稿，确认后一键写入。
                  </p>
                </div>

                <div className="space-y-2 rounded-sm border border-line-soft bg-paper/75 p-3">
                  <Label htmlFor="asg-exam-file" className="text-xs font-bold text-ink">
                    方式一：上传试卷文件（PDF / Word / 图片）
                  </Label>
                  <input
                    ref={examFileInputRef}
                    id="asg-exam-file"
                    type="file"
                    accept=".pdf,.doc,.docx,.png,.jpg,.jpeg"
                    className="sr-only"
                    data-testid="assignment-exam-file-input"
                    onChange={(e) => setExamFile(e.target.files?.[0] ?? null)}
                  />
                  <div
                    role="region"
                    aria-label="试卷文件上传区"
                    data-testid="assignment-exam-file-dropzone"
                    onDragOver={(e) => {
                      e.preventDefault();
                      setExamFileDragOver(true);
                    }}
                    onDragLeave={() => setExamFileDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setExamFileDragOver(false);
                      const dropped = e.dataTransfer.files?.[0] ?? null;
                      if (dropped) {
                        setExamFile(dropped);
                      }
                    }}
                    className={`flex flex-col gap-2 rounded-sm border border-dashed p-3 transition-colors ${
                      examFileDragOver
                        ? "border-ink-you bg-paper-shade/60"
                        : "border-line bg-paper/60 hover:bg-paper-shade/35"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="assignment-exam-file-trigger"
                        onClick={() => examFileInputRef.current?.click()}
                      >
                        <FileUp className="size-3.5" />
                        <span>
                          {examFile ? "重新选择试卷文件" : "选择试卷文件（PDF / Word / 图片）"}
                        </span>
                      </Button>
                      <span className="text-xs text-ink-muted">
                        支持点击选择或拖拽上传
                      </span>
                    </div>
                    {examFile ? (
                      <div
                        className="flex items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper px-2.5 py-1.5 text-xs"
                        data-testid="assignment-exam-file-selected"
                      >
                        <span className="min-w-0 flex-1 truncate text-ink" title={examFile.name}>
                          已选文件：{examFile.name}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          aria-label="清除已选试卷文件"
                          data-testid="assignment-exam-file-clear"
                          className="h-6 px-1.5 text-ink-muted hover:text-red"
                          onClick={() => {
                            setExamFile(null);
                            if (examFileInputRef.current) {
                              examFileInputRef.current.value = "";
                            }
                          }}
                        >
                          <X className="size-3.5" />
                          <span>清除</span>
                        </Button>
                      </div>
                    ) : (
                      <p className="text-xs text-ink-muted">
                        暂未选择文件，支持 PDF、DOC/DOCX 与 PNG/JPG 试卷图片。
                      </p>
                    )}
                  </div>
                </div>

                <div className="space-y-2 rounded-sm border border-line-soft bg-paper/75 p-3">
                  <Label htmlFor="asg-exam-paste" className="text-xs">
                    方式二：粘贴原始题干文本
                  </Label>
                  <Textarea
                    id="asg-exam-paste"
                    rows={5}
                    value={examPasteText}
                    data-testid="assignment-exam-paste-input"
                    onChange={(e) => setExamPasteText(e.target.value)}
                    placeholder="例如：1. 已知二次函数 y=x^2-4x+3，求顶点坐标（10分）&#10;2. 解方程 x^2-5x+6=0（10分）"
                    className="text-xs"
                  />
                </div>

                <Button
                  type="button"
                  size="sm"
                  data-testid="assignment-exam-parse-btn"
                  disabled={!examFile && !examPasteText.trim()}
                  onClick={() => setQuestionDraftNonce((n) => n + 1)}
                >
                  <Sparkles className="size-3.5" />
                  <span>AI 结构化拆题</span>
                </Button>
              </Paper>
            ) : null}

            {/* 右侧内置插槽：复用 / 跨班克隆历史作业 */}
            {drawerSlot === "reuse" ? (
              <Paper
                stock="slip"
                edge="cut"
                tilt={false}
                seed="asg-slot-reuse"
                data-testid="assignment-slot-reuse-panel"
                className="space-y-3 p-4 lg:col-span-5"
              >
                <div>
                  <p className="font-hand text-base font-bold text-ink">
                    {reusePinnedAssignment ? "克隆作业到其他班级" : "复用其他班 / 历史班作业"}
                  </p>
                  <p className="text-xs text-ink-muted">
                    完整复制题目、评分量规、附件与迟交/放分策略；原班分层学生或小组定向将自动清空，面向目标班全班。
                  </p>
                </div>

                {reusePinnedAssignment ? (
                  <div className="space-y-1.5 rounded-sm border border-line-soft bg-paper/75 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs text-ink-muted">源作业</p>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-xs"
                        onClick={() => {
                          setReusePinnedAssignment(null);
                          setReuseTargetClassIds(activeClass?.id ? [activeClass.id] : []);
                        }}
                      >
                        切换其他源作业
                      </Button>
                    </div>
                    <p className="font-hand text-base font-bold text-ink">
                      {reusePinnedAssignment.titleZh}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                      <span>所属班级：{activeClass?.className || "当前班级"}</span>
                      <span>·</span>
                      <span>满分 {reusePinnedAssignment.maxScore ?? 100} 分</span>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3 rounded-sm border border-line-soft bg-paper/75 p-3">
                    <div className="grid gap-1.5">
                      <Label className="text-xs">1. 选择源班级（含已归档历史班级）</Label>
                      <Select
                        value={reuseSourceClassId || "__none__"}
                        disabled={loadingReuseSourceClasses}
                        onValueChange={(v) => setReuseSourceClassId(v === "__none__" ? "" : v)}
                      >
                        <SelectTrigger data-testid="reuse-source-class-select">
                          <SelectValue
                            placeholder={loadingReuseSourceClasses ? "加载班级列表..." : "选择源班级"}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {reuseAllSourceClasses.length === 0 ? (
                            <SelectItem value="__none__">暂无可访问班级</SelectItem>
                          ) : (
                            reuseAllSourceClasses.map((cls) => (
                              <SelectItem key={cls.id} value={cls.id}>
                                {cls.className}
                                {cls.archivedAt
                                  ? "（已归档）"
                                  : cls.id === activeClass?.id
                                    ? "（当前班）"
                                    : ""}
                              </SelectItem>
                            ))
                          )}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="grid gap-1.5">
                      <Label className="text-xs">2. 选择要复用的源作业</Label>
                      {loadingReuseSourceAssignments ? (
                        <p className="text-xs text-ink-muted">正在加载该班作业目录...</p>
                      ) : reuseSourceAssignments.length === 0 ? (
                        <p className="text-xs text-ink-muted">该班级暂无可复用的作业。</p>
                      ) : (
                        <Select
                          value={reuseSelectedAssignmentId}
                          onValueChange={setReuseSelectedAssignmentId}
                        >
                          <SelectTrigger data-testid="reuse-source-assignment-select">
                            <SelectValue placeholder="选择一份历史作业" />
                          </SelectTrigger>
                          <SelectContent>
                            {reuseSourceAssignments.map((asg) => (
                              <SelectItem key={asg.id} value={asg.id}>
                                {asg.titleZh}（满分 {asg.maxScore ?? 100}）
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                  </div>
                )}

                <div className="space-y-2 rounded-sm border border-line-soft bg-paper/75 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Label className="text-xs font-medium text-ink">目标班级（可多选）</Label>
                      <Badge variant="outline" className="tabular-nums text-xs">
                        已选 {reuseTargetClassIds.length} 个班
                      </Badge>
                    </div>
                    <div className="flex items-center gap-1">
                      {reuseOtherParallelClassIds.length > 0 ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          data-testid="clone-select-other-classes-btn"
                          onClick={() => setReuseTargetClassIds(reuseOtherParallelClassIds)}
                        >
                          全选其他平行班
                        </Button>
                      ) : null}
                      {reuseTargetClassIds.length > 0 ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setReuseTargetClassIds([])}
                        >
                          清空
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  {assignableClasses.length === 0 ? (
                    <p className="text-xs text-ink-muted">暂无可用的目标班级。</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {assignableClasses.map((cls) => {
                        const checked = reuseTargetClassIds.includes(cls.id);
                        const isCurrent = cls.id === activeClass?.id;
                        return (
                          <label
                            key={cls.id}
                            className="flex cursor-pointer items-center gap-1.5 rounded-sm border border-line-soft bg-paper px-2.5 py-1.5 text-xs text-ink"
                          >
                            <Checkbox
                              data-testid={`clone-target-class-${cls.id}`}
                              checked={checked}
                              onCheckedChange={(val) =>
                                handleToggleReuseTargetClass(cls.id, val === true)
                              }
                            />
                            <span>{cls.className}</span>
                            {isCurrent ? (
                              <Badge variant="secondary" className="text-xs">
                                当前班
                              </Badge>
                            ) : null}
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <Label htmlFor="clone-asg-due" className="text-xs">
                      新截止时间
                    </Label>
                    <Input
                      id="clone-asg-due"
                      data-testid="clone-due-input"
                      type="datetime-local"
                      value={reuseDueAtInput}
                      onChange={(e) => setReuseDueAtInput(e.target.value)}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="clone-asg-publish-at" className="text-xs">
                      定时发布时间（选填）
                    </Label>
                    <Input
                      id="clone-asg-publish-at"
                      data-testid="clone-publish-at-input"
                      type="datetime-local"
                      value={reusePublishAtInput}
                      onChange={(e) => setReusePublishAtInput(e.target.value)}
                    />
                  </div>
                </div>

                <div className="grid gap-1.5">
                  <Label className="text-xs">克隆后的发布状态</Label>
                  <Select
                    value={reuseCloneStatus}
                    onValueChange={(v) => setReuseCloneStatus(v as "published" | "draft")}
                  >
                    <SelectTrigger data-testid="clone-status-select">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="published">立即发布（学生可见）</SelectItem>
                      <SelectItem value="draft">保存为草稿（暂不对学生公开）</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    data-testid="clone-assignment-submit-btn"
                    disabled={
                      reuseSubmitting ||
                      !effectiveReuseSourceAssignment ||
                      reuseTargetClassIds.length === 0
                    }
                    onClick={() => void handleSubmitReuseClone()}
                  >
                    <Copy className="size-3.5" />
                    <span>
                      {reuseSubmitting
                        ? "正在克隆..."
                        : reuseCloneStatus === "draft"
                          ? `克隆为草稿 (${reuseTargetClassIds.length} 班)`
                          : `确认克隆并发布 (${reuseTargetClassIds.length} 班)`}
                    </span>
                  </Button>
                </div>
              </Paper>
            ) : null}
          </div>
          </ScrollCueContainer>
        </Paper>
      </WorkspacePageView>

      <AlertDialog
        open={Boolean(pendingOverwriteDraft)}
        onOpenChange={(open) => {
          if (!open) setPendingOverwriteDraft(null);
        }}
      >
        <AlertDialogContent data-testid="assignment-prefill-overwrite-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>覆盖当前未保存的作业草稿？</AlertDialogTitle>
            <AlertDialogDescription>
              当前作业抽屉中仍有未发布的编辑内容。确认后将载入来自
              {pendingOverwriteDraft?.lockedTargetStudent
                ? `学生「${pendingOverwriteDraft.lockedTargetStudent.name}」360° 画像`
                : pendingOverwriteDraft?.sourceLessonPlanId
                  ? "备课教案"
                  : "跨页工作流"}
              的新作业草稿《{pendingOverwriteDraft?.titleZh}》。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setPendingOverwriteDraft(null)}>
              保留当前编辑
            </AlertDialogCancel>
            <AlertDialogAction
              data-testid="assignment-prefill-overwrite-confirm"
              onClick={() => {
                if (pendingOverwriteDraft) {
                  applyPrefillDraftToForm(pendingOverwriteDraft);
                }
                setPendingOverwriteDraft(null);
              }}
            >
              确认覆盖并载入
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={Boolean(pendingApplyRubricTemplate)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingApplyRubricTemplate(null);
        }}
      >
        <AlertDialogContent data-testid="rubric-import-overwrite-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>覆盖当前已编辑的评分量规？</AlertDialogTitle>
            <AlertDialogDescription>
              当前作业的评分量规已有自定义修改。确认后将替换为模板《
              {pendingApplyRubricTemplate?.title}》，作业标题、题干与题目列表将保持不变。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setPendingApplyRubricTemplate(null)}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              data-testid="rubric-import-overwrite-confirm"
              onClick={() => {
                if (pendingApplyRubricTemplate) {
                  applyRubricTemplateToForm(pendingApplyRubricTemplate);
                }
                setPendingApplyRubricTemplate(null);
              }}
            >
              确认覆盖量规
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <InAppDocumentPreviewDialog
        open={attachmentPreviewOpen && Boolean(attachmentKey)}
        onOpenChange={setAttachmentPreviewOpen}
        url={attachmentKey ? buildStorageDownloadUrl(attachmentKey, "inline") : null}
        downloadUrl={attachmentKey ? buildStorageDownloadUrl(attachmentKey, "attachment") : null}
        title={attachmentKey ? attachmentKey.split("/").pop() || "作业附件" : "作业附件"}
        filename={attachmentKey ? attachmentKey.split("/").pop() || undefined : undefined}
        testId="teacher-assignment-attachment-preview-dialog"
      />
    </>
  );
});

