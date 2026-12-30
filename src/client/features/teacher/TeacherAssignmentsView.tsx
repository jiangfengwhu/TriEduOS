import {
  Component,
  lazy,
  memo,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
  type RefObject,
} from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  BellRing,
  BookMarked,
  BookOpenCheck,
  BookmarkPlus,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Copy,
  Eye,
  FileScan,
  FileUp,
  FolderOpen,
  History,
  Layers,
  List,
  Loader2,
  MessageSquareQuote,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Send,
  Share2,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import type {
  AssignmentCategory,
  AssignmentItem,
  AssignmentQuestion,
  AssignmentQuestionAnalyticsResponse,
  AssignmentRubricItem,
  ClassStudentSummary,
  ClassStudyGroup,
  CloneAssignmentRequest,
  GradeReleasePolicy,
  LessonPlanToAssignmentDraft,
  QuestionAnalyticsItem,
  QuestionScoreItem,
  RemediationLessonContext,
  RubricTemplateItem,
  SchoolClassSummary,
  SchoolQuestionItem,
  SubmissionItem,
  SubmissionVersionItem,
  TeacherCommentTemplate,
  TextbookChapterNode,
  TextbookSummary,
} from "@shared/types";
import {
  buildStorageDownloadUrl,
  cloneAssignment,
  collectQuestionsFromAssignmentApi,
  createClassAssignment,
  createCommentTemplateApi,
  deleteAssignment,
  deleteCommentTemplateApi,
  fetchClassMistakesAnalyticsApi,
  fetchTextbookDetail,
  fetchTextbooks,
  generateAssignmentAI,
  getActiveProviderRequestConfig,
  getAssignmentQuestionAnalyticsApi,
  gradeSubmission,
  isOfflineQueuedError,
  listAssignmentSubmissions,
  listClassAssignments,
  listClassStudents,
  listClassStudyGroups,
  listCommentTemplatesApi,
  listSchoolQuestionsApi,
  listSubmissionVersions,
  loadClientAISettings,
  parseExamToAssignmentApi,
  releaseAssignmentGrades,
  remindMissingSubmissions,
  requestAIGradeSuggestion,
  returnSubmissionForRevision,
  updateAssignment,
  updateCommentTemplateApi,
  uploadStorageFile,
} from "@/api";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useTeacherDraftGuard } from "@/hooks/useTeacherDraftGuard";
import { isSubstituteClassRole } from "@/lib/class-role-capabilities";
import { isAbortError, runWithConcurrency } from "@/lib/concurrency";
import { buildQuestionAnalyticsRemediationContext } from "@/lib/remediation-context";
import { listClassesByStatus, type ClassLifecycleSummary } from "@/lib/class-lifecycle-api";
import { InlineStructuredDraftShell } from "@/features/agent/InlineStructuredDraftShell";
import { InlineTextAssistTrigger } from "@/features/agent/InlineTextAssistTrigger";
import {
  AssignmentDeadlineCalendar,
  type CalendarAssignmentItem,
} from "@/features/shared/AssignmentDeadlineCalendar";
import { ClassCommentThread } from "@/features/shared/ClassCommentThread";
import type { ShareLinkDialogTarget } from "@/features/share/ShareLinkDialog";
import { VoiceAudioBubble } from "@/features/shared/VoiceAudioBubble";
import {
  VoiceRecorderBar,
  type RecordedVoicePayload,
} from "@/features/shared/VoiceRecorderBar";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { WorkspacePageView } from "@/features/shell/WorkspaceRouteContext";
import {
  PhotoAnnotationCanvas,
  resolveSubmissionAttachmentKeys,
  type PhotoAnnotationSavePayload,
} from "@/components/assignments/PhotoAnnotationCanvas";
import type { PrintWorksheetItemSnapshot } from "@/lib/paper-scan-worksheet-api";
import {
  buildPreGradeDraft,
  convertAssignmentQuestionsToDrafts,
  convertDraftsToAssignmentQuestions,
  convertSchoolQuestionsToAssignmentQuestions,
  formatAssignmentQuestionTypeLabel,
  formatQuestionsToAssignmentDescription,
  formatTextbookChapterOptionLabel,
  mergeUniqueKnowledgePoints,
  parseExamQuestionsDraft,
  parseRubricDraft,
  QUESTION_TYPE_LABELS,
  requestStructuredAIDraft,
  resolveFlatTextbookChapters,
  type PreGradeDraft,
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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { RichMarkdownMath } from "@/components/ui/rich-markdown-math";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import { Tally } from "@/components/ui/tally";
import { Textarea } from "@/components/ui/textarea";
import {
  extractSubjectToolBlocks,
  removeSubjectToolBlockAt,
  stripSubjectToolBlocksForSpeech,
  type SubjectToolBlockMatch,
} from "@/features/subject-tools/block-codec";
import { SubjectToolContentRenderer } from "@/features/subject-tools/SubjectToolContentRenderer";
import { formatShortMonthDayTime } from "@/lib/datetime";
import {
  useRoleSandboxWriteGuard,
  WorkbenchSectionSkeleton,
} from "@/features/shared/workbench-primitives";
import type { TeacherTabId } from "./shared";
import {
  useTeacherViewAssistantContext,
  type TeacherViewAssistantContextInput,
} from "./useTeacherViewAssistantContext";
import { RubricItemsEditor } from "./RubricItemsEditor";
import {
  cloneRubricItems,
  COMMENT_CATEGORY_PRESETS,
  DEFAULT_FALLBACK_COMMENTS,
  filterCommentTemplates,
  formatCommentCategoryLabel,
  hasCustomRubricEdits,
  sortCommentTemplates,
  validateRubricItemsClient,
} from "./rubricTemplateHelpers";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";

const LazyPrintableWorksheetDialog = lazy(() =>
  import("@/features/shared/PrintableWorksheetDialog").then((m) => ({
    default: m.PrintableWorksheetDialog,
  })),
);

const LazyPaperScanArchiveDialog = lazy(() =>
  import("./PaperScanArchiveDialog").then((m) => ({
    default: m.PaperScanArchiveDialog,
  })),
);

const LazyTeacherRecycleBinSheet = lazy(() =>
  import("./TeacherRecycleBinSheet").then((m) => ({
    default: m.TeacherRecycleBinSheet,
  })),
);

const LazyShareLinkDialog = lazy(() =>
  import("@/features/share/ShareLinkDialog").then((m) => ({
    default: m.ShareLinkDialog,
  })),
);

const LazyRubricTemplateManagerSheet = lazy(() =>
  import("./RubricTemplateManagerSheet").then((m) => ({
    default: m.RubricTemplateManagerSheet,
  })),
);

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

function AssignmentLazyOverlayFallback({ label }: { label: string }) {
  return (
    <div
      className="flex min-h-20 items-center justify-center gap-2 rounded-sm border border-dashed border-line-soft bg-paper-shade/40 px-4 py-3 text-xs text-ink-muted"
      data-assignment-overlay-loading="true"
      role="status"
      aria-live="polite"
    >
      <Loader2 className="size-4 shrink-0 animate-spin text-ink-you motion-reduce:animate-none" />
      <span>{label}</span>
    </div>
  );
}

export interface TeacherAssignmentsViewProps {
  classes: SchoolClassSummary[];
  initialAssignments: AssignmentItem[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  currentUserId?: string;
  currentUserRole?: string;
  schoolId?: string;
  onNavigateTab?: (tab: TeacherTabId) => void;
  onRefreshWorkspace?: () => void;
  initialGradingAssignmentId?: string | null;
  initialGradingStudentId?: string | null;
  gradingReturnTab?: TeacherTabId | null;
  onReturnFromGrading?: () => void;
  onClearInitialGrading?: () => void;
  initialAction?: "create-assignment" | null;
  onClearInitialAction?: () => void;
  pendingAssignmentDraft?: LessonPlanToAssignmentDraft | null;
  onClearPendingAssignmentDraft?: () => void;
  onStartRemediationLesson?: (ctx: RemediationLessonContext) => void;
  pendingAgentPrefill?: PendingAgentPrefill | null;
  onClearPendingPrefill?: (nonce?: number) => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: (nonce?: number) => void;
}

export function buildInitialQuestionScoresMap(
  questions: AssignmentQuestion[] | undefined,
  submission: SubmissionItem | null,
): Record<string, number> {
  const map: Record<string, number> = {};
  if (!questions || questions.length === 0) return map;
  const existing = new Map<string, QuestionScoreItem>();
  for (const item of submission?.questionScores ?? []) {
    if (item.questionId) existing.set(item.questionId, item);
  }
  for (const q of questions) {
    const saved = existing.get(q.id);
    if (saved && typeof saved.score === "number") {
      map[q.id] = saved.score;
    } else {
      map[q.id] = 0;
    }
  }
  return map;
}

export function computeQuestionScoresTotal(
  questions: AssignmentQuestion[] | undefined,
  scoresMap: Record<string, number>,
): number {
  if (!questions || questions.length === 0) return 0;
  return questions.reduce((sum, q) => sum + (Number(scoresMap[q.id]) || 0), 0);
}

export function buildQuestionScoresPayload(
  questions: AssignmentQuestion[] | undefined,
  scoresMap: Record<string, number>,
): QuestionScoreItem[] | undefined {
  if (!questions || questions.length === 0) return undefined;
  return questions.map((q) => {
    const maxPoints = Number(q.points) > 0 ? Number(q.points) : 10;
    const score = Math.max(0, Math.min(maxPoints, Number(scoresMap[q.id]) || 0));
    return {
      questionId: q.id,
      score,
      maxPoints,
    };
  });
}

type StatusFilter = "all" | "published" | "draft" | "closed";
type AssignmentDrawerSlot = "none" | "bank" | "exam" | "reuse";
export type AssignmentTargetMode = "all" | "groups" | "students";

export interface TeacherAssignmentDraftData {
  titleZh: string;
  titleEn: string;
  descriptionZh: string;
  descriptionEn: string;
  dueAt: string;
  publishAt: string;
  assignmentType: AssignmentCategory;
  maxScore: string;
  status: "draft" | "published" | "closed";
  rubric: AssignmentRubricItem[];
  gradeReleasePolicy: GradeReleasePolicy;
  targetMode: AssignmentTargetMode;
  selectedTargetGroupIds: string[];
  selectedTargetStudentIds: string[];
  textbookId: string;
  chapterId: string;
  lateWindowMinutes: number;
  lateDeductPercent: number;
  timeLimitGraceSeconds: number;
  attachmentKey: string;
}

const DEFAULT_RUBRIC_ITEMS: AssignmentRubricItem[] = [
  { criterion: "解题思路与步骤完整度", maxPoints: 50, description: "逻辑清晰、步骤规范" },
  { criterion: "计算准确与规范作答", maxPoints: 50, description: "结果正确、书写工整" },
];

export function formatGradingVersionTriggerLabel(triggerEvent: string): string {
  switch (triggerEvent) {
    case "return":
      return "退回订正快照";
    case "resubmit":
      return "订正重交";
    case "submit":
      return "提交记录";
    case "current":
      return "当前版本";
    case "regrade_snapshot":
      return "重评快照";
    case "paper_scan_overwrite":
      return "扫卷覆盖快照";
    default:
      return "历史版本";
  }
}

export interface GradingContentErrorBoundaryProps {
  /** 随答卷或版本切换变化的重置键，避免错误态跨答卷残留 */
  resetKey: string;
  /** 渲染异常时安全回退展示的原始纯文本 */
  fallbackText: string;
  /** 紧凑模式（用于客观题行内答案等窄区域） */
  compact?: boolean;
  className?: string;
  children: ReactNode;
}

interface GradingContentErrorBoundaryState {
  hasError: boolean;
}

/**
 * 教师批改工作台局部错误边界：
 * 隔离 RichMarkdownMath 异步分包或互动教具外层渲染异常，安全回退至纯文本并保留完整打分流程。
 */
export class GradingContentErrorBoundary extends Component<
  GradingContentErrorBoundaryProps,
  GradingContentErrorBoundaryState
> {
  override state: GradingContentErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): GradingContentErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[GradingContentErrorBoundary]", error, info.componentStack);
  }

  override componentDidUpdate(prevProps: GradingContentErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false });
  };

  override render() {
    if (this.state.hasError) {
      if (this.props.compact) {
        return (
          <div
            role="status"
            data-testid="grading-content-error-fallback"
            className={`space-y-1 text-right ${this.props.className ?? ""}`}
          >
            <div className="inline-flex items-center gap-1 text-xs text-ink-muted">
              <AlertTriangle className="size-3 shrink-0 text-red" aria-hidden="true" />
              <span>已降级纯文本</span>
            </div>
            <div
              data-testid="grading-content-fallback-text"
              className="whitespace-pre-wrap break-words font-mono text-xs font-medium text-ink"
            >
              {this.props.fallbackText}
            </div>
          </div>
        );
      }

      return (
        <div
          role="status"
          data-testid="grading-content-error-fallback"
          className={`space-y-2.5 rounded-sm border border-line-soft bg-paper-shade/40 p-3.5 ${this.props.className ?? ""}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
            <span className="flex items-center gap-1.5 font-medium text-ink">
              <AlertTriangle className="size-3.5 shrink-0 text-red" aria-hidden="true" />
              <span>富文本或互动教具渲染异常，已自动回退为纯文本展示，不影响继续批改。</span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 gap-1 px-2 text-xs"
              onClick={this.handleRetry}
            >
              <RotateCcw className="size-3" />
              <span>重试渲染</span>
            </Button>
          </div>
          <div
            data-testid="grading-content-fallback-text"
            className="whitespace-pre-wrap break-words text-sm leading-7 text-ink"
          >
            {this.props.fallbackText}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export interface GradingSubmissionRichBodyProps {
  content?: string | null;
  subject?: string;
  resetKey: string;
  emptyText: string;
  className?: string;
  testId?: string;
}

export function GradingSubmissionRichBody({
  content,
  subject,
  resetKey,
  emptyText,
  className = "text-base leading-7 text-ink",
  testId = "grading-submission-rich-content",
}: GradingSubmissionRichBodyProps) {
  if (!content?.trim()) {
    return (
      <div className="whitespace-pre-wrap font-hand text-base leading-7 text-ink">
        {emptyText}
      </div>
    );
  }

  return (
    <GradingContentErrorBoundary resetKey={resetKey} fallbackText={content}>
      <div data-testid={testId}>
        <SubjectToolContentRenderer
          content={content}
          subject={subject}
          mode="readonly"
          className={className}
        />
      </div>
    </GradingContentErrorBoundary>
  );
}

export interface GradingQuizAnswersDetailProps {
  answers?: SubmissionItem["quizAnswers"];
  resetKeyPrefix: string;
  title?: string;
  compactHeader?: boolean;
}

export function GradingQuizAnswersDetail({
  answers,
  resetKeyPrefix,
  title = "客观题作答明细",
  compactHeader = false,
}: GradingQuizAnswersDetailProps) {
  if (!answers || answers.length === 0) return null;

  return (
    <Paper
      stock="slip"
      edge="cut"
      tilt={false}
      seed={`obj-answers-${resetKeyPrefix}`}
      className="space-y-2 p-3.5"
    >
      <p className={compactHeader ? "font-hand text-xs font-bold text-ink" : "font-hand text-sm font-bold text-ink"}>
        {title}
      </p>
      {answers.map((qa, i) => (
        <div
          key={qa.questionId}
          data-testid={`grading-quiz-answer-${qa.questionId}`}
          className="flex items-start justify-between gap-3 text-xs"
        >
          <span className="shrink-0 pt-0.5 text-ink-muted">第 {i + 1} 题</span>
          <div className="min-w-0 text-right">
            {qa.answer?.trim() ? (
              <GradingContentErrorBoundary
                resetKey={`${resetKeyPrefix}-${qa.questionId}-${qa.answer}`}
                fallbackText={qa.answer}
                compact
              >
                <RichMarkdownMath
                  content={qa.answer}
                  compact
                  className="font-medium text-ink"
                />
              </GradingContentErrorBoundary>
            ) : (
              <span className="text-ink-muted">（未作答）</span>
            )}
          </div>
        </div>
      ))}
    </Paper>
  );
}

export function buildDefaultAssignmentDueAt(now = new Date()): string {
  const target = new Date(now.getTime() + 3 * 86400_000);
  target.setHours(21, 0, 0, 0);
  const year = target.getFullYear();
  const month = String(target.getMonth() + 1).padStart(2, "0");
  const day = String(target.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}T21:00`;
}

export function buildAssignmentDraftEntityId(
  editingId: string | null | undefined,
  selectedClassId: string | null | undefined,
): string {
  const trimmedEditing = editingId?.trim();
  if (trimmedEditing) return trimmedEditing;
  const trimmedClass = selectedClassId?.trim();
  return `new:${trimmedClass || "unassigned"}`;
}

export function buildCloneAssignmentPayload(input: {
  targetClassIds: string[];
  dueAt?: string;
  publishAt?: string | null;
  status?: "draft" | "published" | "closed";
}): CloneAssignmentRequest {
  const seen = new Set<string>();
  const targetClassIds: string[] = [];
  for (const rawId of input.targetClassIds) {
    const id = rawId.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    targetClassIds.push(id);
  }

  const payload: CloneAssignmentRequest = {
    targetClassIds,
    status:
      input.status === "draft" || input.status === "published" || input.status === "closed"
        ? input.status
        : "published",
  };

  const trimmedDue = input.dueAt?.trim() ?? "";
  if (trimmedDue) {
    const parsedDue = new Date(trimmedDue);
    if (!Number.isNaN(parsedDue.getTime())) {
      payload.dueAt = parsedDue.toISOString();
    }
  }

  const trimmedPublish = input.publishAt?.trim() ?? "";
  if (trimmedPublish) {
    const parsedPublish = new Date(trimmedPublish);
    if (!Number.isNaN(parsedPublish.getTime())) {
      payload.publishAt = parsedPublish.toISOString();
    }
  } else {
    payload.publishAt = null;
  }

  return payload;
}

export function buildCreateTargetClassIds(
  primaryClassId: string,
  selectedClassIds: string[],
): string[] {
  const primary = primaryClassId.trim();
  const seen = new Set<string>(primary ? [primary] : []);
  const extra: string[] = [];
  for (const rawId of selectedClassIds) {
    const id = rawId.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    extra.push(id);
  }
  return extra;
}

export function formatDateTimeLocalInput(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return "";
  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const day = String(parsed.getDate()).padStart(2, "0");
  const hours = String(parsed.getHours()).padStart(2, "0");
  const minutes = String(parsed.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

const VALID_ASSIGNMENT_CATEGORIES: ReadonlySet<AssignmentCategory> = new Set<AssignmentCategory>([
  "homework",
  "quiz",
  "midterm",
  "final",
  "participation",
]);

function normalizeAssignmentCategory(
  value: unknown,
  fallback: AssignmentCategory = "homework",
): AssignmentCategory {
  if (typeof value === "string") {
    const trimmed = value.trim() as AssignmentCategory;
    if (VALID_ASSIGNMENT_CATEGORIES.has(trimmed)) {
      return trimmed;
    }
  }
  return fallback;
}

function normalizeAssignmentStatus(
  value: unknown,
): "draft" | "published" | "closed" | undefined {
  if (value === "draft" || value === "published" || value === "closed") {
    return value;
  }
  return undefined;
}

function normalizeClassIdList(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of values) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/**
 * 将 AI 审批卡片（create_class_assignment）的 draftParams 完整映射为 LessonPlanToAssignmentDraft，
 * 完整覆盖 classId、targetClassIds、titleZh、titleEn、descriptionZh、descriptionEn、
 * dueAt、publishAt、assignmentType、status 与 maxScore 全部 11 个可编辑字段。
 */
export function buildAssignmentPrefillDraftFromAgent(
  draft: Record<string, unknown>,
  options?: { fallbackClassId?: string; entityLabel?: string },
): LessonPlanToAssignmentDraft {
  const titleZh =
    (typeof draft.titleZh === "string" && draft.titleZh.trim()) ||
    (typeof draft.title === "string" && draft.title.trim()) ||
    options?.entityLabel?.trim() ||
    "AI 作业草稿";
  const titleEn =
    typeof draft.titleEn === "string" && draft.titleEn.trim()
      ? draft.titleEn.trim()
      : undefined;
  const descriptionZh =
    (typeof draft.descriptionZh === "string" && draft.descriptionZh.trim()) ||
    (typeof draft.description === "string" && draft.description.trim()) ||
    "";
  const descriptionEn =
    typeof draft.descriptionEn === "string" && draft.descriptionEn.trim()
      ? draft.descriptionEn.trim()
      : undefined;
  const knowledgePoints = Array.isArray(draft.knowledgePoints)
    ? draft.knowledgePoints.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      )
    : [];
  const questions = Array.isArray(draft.questions)
    ? (draft.questions as AssignmentQuestion[])
    : [];
  const targetClassId =
    typeof draft.classId === "string" && draft.classId.trim()
      ? draft.classId.trim()
      : options?.fallbackClassId;
  const targetClassIds = normalizeClassIdList(draft.targetClassIds);
  const dueAt =
    typeof draft.dueAt === "string" && draft.dueAt.trim() ? draft.dueAt.trim() : undefined;
  const publishAt =
    typeof draft.publishAt === "string" && draft.publishAt.trim()
      ? draft.publishAt.trim()
      : draft.publishAt === null
        ? null
        : undefined;
  const assignmentType =
    typeof draft.assignmentType === "string" &&
    VALID_ASSIGNMENT_CATEGORIES.has(draft.assignmentType.trim() as AssignmentCategory)
      ? (draft.assignmentType.trim() as AssignmentCategory)
      : undefined;
  const status = normalizeAssignmentStatus(draft.status);
  const parsedMaxScore =
    typeof draft.maxScore === "number"
      ? draft.maxScore
      : typeof draft.maxScore === "string" && draft.maxScore.trim()
        ? Number(draft.maxScore)
        : NaN;
  const maxScore =
    Number.isFinite(parsedMaxScore) && parsedMaxScore > 0 ? parsedMaxScore : undefined;

  return {
    titleZh,
    titleEn,
    descriptionZh,
    descriptionEn,
    subject: typeof draft.subject === "string" ? draft.subject.trim() : undefined,
    textbookId: typeof draft.textbookId === "string" ? draft.textbookId.trim() : null,
    chapterId: typeof draft.chapterId === "string" ? draft.chapterId.trim() : null,
    knowledgePoints,
    questions,
    layerFilter: "all",
    targetClassId,
    ...(targetClassIds.length > 0 ? { targetClassIds } : {}),
    ...(dueAt ? { dueAt } : {}),
    ...(publishAt !== undefined ? { publishAt } : {}),
    ...(assignmentType ? { assignmentType } : {}),
    ...(status ? { status } : {}),
    ...(maxScore !== undefined ? { maxScore } : {}),
  };
}

/**
 * 将 LessonPlanToAssignmentDraft 应用到作业编辑器表单快照与目标班级列表，
 * 确保全部 11 个 HITL 字段与扩展字段均无损回填。
 */
export function resolveAssignmentPrefillFormValues(
  draft: LessonPlanToAssignmentDraft,
  options: { activeClassId?: string; fallbackDueAt: string },
): { snapshot: TeacherAssignmentDraftData; selectedTargetClassIds: string[] } {
  const baseline = createEmptyAssignmentDraftBaseline(options.fallbackDueAt);
  const explicitMaxScore =
    typeof draft.maxScore === "number" && Number.isFinite(draft.maxScore) && draft.maxScore > 0
      ? draft.maxScore
      : null;
  const computedMaxScore =
    explicitMaxScore ??
    (draft.questions && draft.questions.length > 0
      ? draft.questions.reduce((sum, q) => sum + (Number(q.points) || 0), 0) || 100
      : 100);
  const resolvedTargetMode: AssignmentTargetMode =
    draft.targetStudentIds && draft.targetStudentIds.length > 0
      ? "students"
      : draft.targetGroupIds && draft.targetGroupIds.length > 0
        ? "groups"
        : "all";
  const resolvedDueAt = formatDateTimeLocalInput(draft.dueAt) || baseline.dueAt;
  const resolvedPublishAt = formatDateTimeLocalInput(draft.publishAt);
  const resolvedAssignmentType = normalizeAssignmentCategory(
    draft.assignmentType,
    baseline.assignmentType,
  );
  const resolvedStatus = normalizeAssignmentStatus(draft.status) ?? baseline.status;

  const primaryClassId = draft.targetClassId?.trim() || options.activeClassId?.trim() || "";
  const extraClassIds = normalizeClassIdList(draft.targetClassIds);
  const mergedClassIds: string[] = [];
  const seenClasses = new Set<string>();
  for (const cid of [primaryClassId, ...extraClassIds]) {
    if (!cid || seenClasses.has(cid)) continue;
    seenClasses.add(cid);
    mergedClassIds.push(cid);
  }

  return {
    snapshot: {
      ...baseline,
      titleZh: draft.titleZh || "",
      titleEn: draft.titleEn?.trim() || "",
      descriptionZh: draft.descriptionZh || "",
      descriptionEn: draft.descriptionEn?.trim() || "",
      dueAt: resolvedDueAt,
      publishAt: resolvedPublishAt,
      assignmentType: resolvedAssignmentType,
      maxScore: String(computedMaxScore),
      status: resolvedStatus,
      targetMode: resolvedTargetMode,
      selectedTargetGroupIds: draft.targetGroupIds ?? [],
      selectedTargetStudentIds: draft.targetStudentIds ?? [],
      textbookId: draft.textbookId ?? "",
      chapterId: draft.chapterId ?? "",
    },
    selectedTargetClassIds: mergedClassIds,
  };
}

function createEmptyAssignmentDraftBaseline(dueAt: string): TeacherAssignmentDraftData {
  return {
    titleZh: "",
    titleEn: "",
    descriptionZh: "",
    descriptionEn: "",
    dueAt,
    publishAt: "",
    assignmentType: "homework",
    maxScore: "100",
    status: "published",
    rubric: DEFAULT_RUBRIC_ITEMS,
    gradeReleasePolicy: "immediate",
    targetMode: "all",
    selectedTargetGroupIds: [],
    selectedTargetStudentIds: [],
    textbookId: "",
    chapterId: "",
    lateWindowMinutes: 0,
    lateDeductPercent: 0,
    timeLimitGraceSeconds: 0,
    attachmentKey: "",
  };
}

function createAssignmentBaselineFromItem(asg: AssignmentItem): TeacherAssignmentDraftData {
  const groupIds = Array.isArray(asg.targetGroupIds) ? asg.targetGroupIds : [];
  const studentIds = Array.isArray(asg.targetStudentIds) ? asg.targetStudentIds : [];
  const targetMode: AssignmentTargetMode =
    groupIds.length > 0 ? "groups" : studentIds.length > 0 ? "students" : "all";
  return {
    titleZh: asg.titleZh,
    titleEn: asg.titleEn && asg.titleEn !== asg.titleZh ? asg.titleEn : "",
    descriptionZh: asg.descriptionZh,
    descriptionEn:
      asg.descriptionEn && asg.descriptionEn !== asg.descriptionZh ? asg.descriptionEn : "",
    dueAt: formatDateTimeLocalInput(asg.dueAt) || (asg.dueAt || new Date().toISOString()).slice(0, 16),
    publishAt: formatDateTimeLocalInput(asg.publishAt),
    assignmentType: normalizeAssignmentCategory(asg.assignmentType, "homework"),
    maxScore: String(asg.maxScore ?? 100),
    status: asg.status,
    rubric: asg.rubric && asg.rubric.length > 0 ? asg.rubric : DEFAULT_RUBRIC_ITEMS,
    gradeReleasePolicy: asg.gradeReleasePolicy === "manual" ? "manual" : "immediate",
    targetMode,
    selectedTargetGroupIds: [...groupIds],
    selectedTargetStudentIds: [...studentIds],
    textbookId: asg.textbookId ?? "",
    chapterId: asg.chapterId ?? "",
    lateWindowMinutes: typeof asg.lateWindowMinutes === "number" ? asg.lateWindowMinutes : 0,
    lateDeductPercent: typeof asg.lateDeductPercent === "number" ? asg.lateDeductPercent : 0,
    timeLimitGraceSeconds:
      typeof asg.timeLimitGraceSeconds === "number" ? asg.timeLimitGraceSeconds : 0,
    attachmentKey: asg.attachmentKey ?? "",
  };
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function toNonNegativeNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Normalizes a restored localStorage draft (including legacy version: 1 drafts missing newer fields)
 * with type guards and safe defaults.
 */
export function normalizeRestoredAssignmentDraft(
  raw: Partial<TeacherAssignmentDraftData> | null | undefined,
  fallbackDueAt: string,
): TeacherAssignmentDraftData {
  const base = createEmptyAssignmentDraftBaseline(fallbackDueAt);
  if (!raw || typeof raw !== "object") return base;

  const status =
    raw.status === "draft" || raw.status === "published" || raw.status === "closed"
      ? raw.status
      : base.status;
  const gradeReleasePolicy: GradeReleasePolicy =
    raw.gradeReleasePolicy === "manual" || raw.gradeReleasePolicy === "immediate"
      ? raw.gradeReleasePolicy
      : base.gradeReleasePolicy;
  const targetMode: AssignmentTargetMode =
    raw.targetMode === "all" || raw.targetMode === "groups" || raw.targetMode === "students"
      ? raw.targetMode
      : base.targetMode;
  const rubric =
    Array.isArray(raw.rubric) && raw.rubric.length > 0
      ? raw.rubric
          .filter(
            (item): item is AssignmentRubricItem =>
              Boolean(item) &&
              typeof item.criterion === "string" &&
              typeof item.maxPoints === "number",
          )
          .map((item) => ({
            criterion: item.criterion,
            maxPoints: item.maxPoints,
            description: typeof item.description === "string" ? item.description : "",
          }))
      : base.rubric;

  return {
    titleZh: typeof raw.titleZh === "string" ? raw.titleZh : base.titleZh,
    titleEn: typeof raw.titleEn === "string" ? raw.titleEn : base.titleEn,
    descriptionZh: typeof raw.descriptionZh === "string" ? raw.descriptionZh : base.descriptionZh,
    descriptionEn: typeof raw.descriptionEn === "string" ? raw.descriptionEn : base.descriptionEn,
    dueAt: typeof raw.dueAt === "string" && raw.dueAt.trim() ? raw.dueAt : base.dueAt,
    publishAt: typeof raw.publishAt === "string" ? raw.publishAt : base.publishAt,
    assignmentType: normalizeAssignmentCategory(raw.assignmentType, base.assignmentType),
    maxScore:
      typeof raw.maxScore === "string" && raw.maxScore.trim()
        ? raw.maxScore
        : typeof raw.maxScore === "number"
          ? String(raw.maxScore)
          : base.maxScore,
    status,
    rubric: rubric.length > 0 ? rubric : base.rubric,
    gradeReleasePolicy,
    targetMode,
    selectedTargetGroupIds: toStringArray(raw.selectedTargetGroupIds),
    selectedTargetStudentIds: toStringArray(raw.selectedTargetStudentIds),
    textbookId: typeof raw.textbookId === "string" ? raw.textbookId : base.textbookId,
    chapterId: typeof raw.chapterId === "string" ? raw.chapterId : base.chapterId,
    lateWindowMinutes: toNonNegativeNumber(raw.lateWindowMinutes, base.lateWindowMinutes),
    lateDeductPercent: toNonNegativeNumber(raw.lateDeductPercent, base.lateDeductPercent),
    timeLimitGraceSeconds: toNonNegativeNumber(
      raw.timeLimitGraceSeconds,
      base.timeLimitGraceSeconds,
    ),
    attachmentKey: typeof raw.attachmentKey === "string" ? raw.attachmentKey : base.attachmentKey,
  };
}

export function isAssignmentDraftDirty(
  current: TeacherAssignmentDraftData,
  baseline: TeacherAssignmentDraftData,
): boolean {
  return (
    current.titleZh !== baseline.titleZh ||
    current.titleEn !== baseline.titleEn ||
    current.descriptionZh !== baseline.descriptionZh ||
    current.descriptionEn !== baseline.descriptionEn ||
    current.dueAt !== baseline.dueAt ||
    current.publishAt !== baseline.publishAt ||
    current.assignmentType !== baseline.assignmentType ||
    current.maxScore !== baseline.maxScore ||
    current.status !== baseline.status ||
    current.gradeReleasePolicy !== baseline.gradeReleasePolicy ||
    current.targetMode !== baseline.targetMode ||
    current.textbookId !== baseline.textbookId ||
    current.chapterId !== baseline.chapterId ||
    current.lateWindowMinutes !== baseline.lateWindowMinutes ||
    current.lateDeductPercent !== baseline.lateDeductPercent ||
    current.timeLimitGraceSeconds !== baseline.timeLimitGraceSeconds ||
    current.attachmentKey !== baseline.attachmentKey ||
    JSON.stringify(current.selectedTargetGroupIds) !==
      JSON.stringify(baseline.selectedTargetGroupIds) ||
    JSON.stringify(current.selectedTargetStudentIds) !==
      JSON.stringify(baseline.selectedTargetStudentIds) ||
    JSON.stringify(current.rubric) !== JSON.stringify(baseline.rubric)
  );
}

function formatDraftTimeLabel(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

interface GradingDraftSnapshot {
  scoreInput: number;
  feedbackInput: string;
  recordedVoice: RecordedVoicePayload | null;
  clearSavedVoice: boolean;
  rubricScores: Record<string, number>;
}

interface AssignmentEditorSession {
  nonce: number;
  editingAsg: AssignmentItem | null;
  initialSlot: AssignmentDrawerSlot;
  prefillDraft?: LessonPlanToAssignmentDraft | null;
  reuseSourceAssignment?: AssignmentItem | null;
  initialBankSearchQuery?: string;
}

const RETURN_REVISION_QUICK_CHIPS = [
  "解题步骤不完整",
  "计算错误需订正",
  "拍照模糊请重拍",
  "漏题未作答",
] as const;

interface AssignmentCardProps {
  assignment: AssignmentItem;
  readOnly?: boolean;
  defaultSubjectCode?: string;
  defaultGradeLevel?: number | null;
  guardWrite?: (actionLabel: string) => boolean;
  onRubricTemplateSaved?: () => void;
  onViewReadOnly?: (asg: AssignmentItem) => void;
  onOpenGrading: (asg: AssignmentItem) => void;
  onRemindMissing: (asg: AssignmentItem) => void;
  onShareWeChat?: (asg: AssignmentItem) => void;
  onCollectToBank?: (asg: AssignmentItem) => void;
  onClone: (asg: AssignmentItem) => void;
  onEdit: (asg: AssignmentItem) => void;
  onDelete: (asg: AssignmentItem) => void;
}

const AssignmentCard = memo(function AssignmentCard({
  assignment: asg,
  readOnly = false,
  defaultSubjectCode = "general",
  defaultGradeLevel = null,
  guardWrite,
  onRubricTemplateSaved,
  onViewReadOnly,
  onOpenGrading,
  onRemindMissing,
  onShareWeChat,
  onCollectToBank,
  onClone,
  onEdit,
  onDelete,
}: AssignmentCardProps) {
  const statusInk =
    asg.status === "published" ? "green" : asg.status === "closed" ? "ink" : "ink-you";
  const statusText =
    asg.status === "published" ? "LIVE" : asg.status === "closed" ? "CLOSED" : "DRAFT";

  return (
    <IndexCard seed={`asg-card-${asg.id}`} hole>
      <IndexCardHeader className="pb-2">
        <div className="flex items-start justify-between gap-2">
          <IndexCardTitle className="font-hand text-base font-bold text-ink">
            {asg.titleZh}
          </IndexCardTitle>
          <Stamp
            text={statusText}
            shape="rect"
            ink={statusInk}
            w={62}
            h={24}
            tilt={-2}
            seed={`asg-st-${asg.id}`}
          />
        </div>
      </IndexCardHeader>
      <IndexCardContent className="space-y-2 text-xs text-ink-soft">
        <p className="line-clamp-2">
          {stripSubjectToolBlocksForSpeech(asg.descriptionZh) || "暂无作业说明"}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline">截止 {formatShortMonthDayTime(asg.dueAt)}</Badge>
          <Badge variant="secondary" className="tabular-nums">
            满分 {asg.maxScore ?? 100}
          </Badge>
          {asg.isScheduled ? <Badge variant="outline">定时发布</Badge> : null}
          {asg.targetGroupIds && asg.targetGroupIds.length > 0 ? (
            <Badge variant="secondary">分层布置</Badge>
          ) : null}
        </div>
      </IndexCardContent>
      <IndexCardFooter className="flex flex-wrap items-center justify-between gap-1.5 pt-2">
        {readOnly ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid={`assignment-readonly-view-btn-${asg.id}`}
            onClick={() => onViewReadOnly?.(asg)}
          >
            <Eye className="size-3.5" />
            <span>查看作业详情</span>
          </Button>
        ) : (
          <>
            <Button type="button" size="sm" onClick={() => onOpenGrading(asg)}>
              <ClipboardCheck className="size-3.5" />
              <span>红笔批改</span>
            </Button>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onRemindMissing(asg)}
                aria-label="一键催交"
              >
                <BellRing className="size-3.5" />
                <span>一键催交</span>
              </Button>
              {guardWrite && asg.rubric && asg.rubric.length > 0 ? (
                <Suspense fallback={null}>
                  <LazySaveRubricTemplatePopover
                    mode="from-assignment"
                    sourceAssignment={asg}
                    defaultSubjectCode={defaultSubjectCode}
                    defaultGradeLevel={defaultGradeLevel}
                    guardWrite={guardWrite}
                    onSaved={() => onRubricTemplateSaved?.()}
                    trigger={
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        data-testid={`assignment-collect-rubric-btn-${asg.id}`}
                        aria-label="收藏量规为模板"
                        title="收藏量规为模板"
                      >
                        <BookmarkPlus className="size-3.5" />
                      </Button>
                    }
                  />
                </Suspense>
              ) : null}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-testid={`assignment-card-more-btn-${asg.id}`}
                    aria-label="更多作业操作"
                  >
                    <MoreHorizontal className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {onShareWeChat ? (
                    <DropdownMenuItem
                      data-testid={`assignment-wechat-share-btn-${asg.id}`}
                      onClick={() => onShareWeChat(asg)}
                    >
                      <Share2 className="size-3.5" />
                      <span>复制微信群作业卡</span>
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={() => onEdit(asg)}>
                    <Pencil className="size-3.5" />
                    <span>编辑</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    data-testid={`assignment-clone-btn-${asg.id}`}
                    onClick={() => onClone(asg)}
                  >
                    <Copy className="size-3.5" />
                    <span>克隆到其他班</span>
                  </DropdownMenuItem>
                  {onCollectToBank ? (
                    <DropdownMenuItem
                      data-testid={`assignment-collect-bank-btn-${asg.id}`}
                      onClick={() => onCollectToBank(asg)}
                    >
                      <BookMarked className="size-3.5" />
                      <span>一键收录至校本题库</span>
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="text-red focus:text-red"
                    onClick={() => onDelete(asg)}
                  >
                    <Trash2 className="size-3.5" />
                    <span>删除作业</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </>
        )}
      </IndexCardFooter>
    </IndexCard>
  );
});

interface RedPenGradingPanelProps {
  gradingAssignment: AssignmentItem;
  activeSubmission: SubmissionItem | null;
  activeClassId?: string;
  currentUserId?: string;
  commentTemplates: TeacherCommentTemplate[];
  onCommentTemplatesChange: (
    updater:
      | TeacherCommentTemplate[]
      | ((prev: TeacherCommentTemplate[]) => TeacherCommentTemplate[]),
  ) => void;
  guardWrite: (actionLabel: string) => boolean;
  gradingDraftCacheRef: RefObject<Map<string, GradingDraftSnapshot>>;
  saveGradeActionRef: RefObject<(() => Promise<void>) | null>;
  onReturnForRevision: (reason: string) => Promise<boolean>;
  onOpenReleaseDialog: () => void;
  onSubmissionGraded: (
    submissionId: string,
    patch: Partial<SubmissionItem>,
  ) => void;
  onAllowCommentsChanged: (assignmentId: string, next: boolean) => void;
  onOpenCommentLibrary?: () => void;
  commentDraftSlot?: ReactNode;
}

function buildInitialGradingDraft(
  submission: SubmissionItem | null,
  maxScore: number,
): GradingDraftSnapshot {
  const rubricMap: Record<string, number> = {};
  for (const rs of submission?.rubricScores ?? []) {
    rubricMap[rs.criterion] = rs.score;
  }
  return {
    scoreInput:
      submission?.score ??
      submission?.autoObjectiveScore ??
      Math.round((maxScore * 85) / 100),
    feedbackInput: submission?.feedback ?? "",
    recordedVoice: null,
    clearSavedVoice: false,
    rubricScores: rubricMap,
  };
}

interface RedPenRubricSectionProps {
  rubric: AssignmentRubricItem[];
  rubricScores: Record<string, number>;
  onRubricScoreChange: (criterion: string, nextVal: number) => void;
}

const RedPenRubricSection = memo(function RedPenRubricSection({
  rubric,
  rubricScores,
  onRubricScoreChange,
}: RedPenRubricSectionProps) {
  return (
    <div className="space-y-2 rounded-sm border border-line-soft/70 bg-paper/50 p-3">
      <p className="font-hand text-xs font-bold text-ink">评分量规（Rubric）</p>
      {rubric.map((r) => {
        const val = rubricScores[r.criterion] ?? Math.round(r.maxPoints * 0.85);
        return (
          <div key={r.criterion} className="flex items-center justify-between gap-2 text-xs">
            <span className="truncate text-ink">{r.criterion}</span>
            <div className="flex items-center gap-1">
              <Input
                type="number"
                min={0}
                max={r.maxPoints}
                value={val}
                onChange={(e) => {
                  const nextVal = Math.max(0, Math.min(r.maxPoints, Number(e.target.value) || 0));
                  onRubricScoreChange(r.criterion, nextVal);
                }}
                className="h-7 w-16 text-right font-mono text-xs tabular-nums"
              />
              <span className="text-ink-muted">/ {r.maxPoints}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
});

interface RedPenPreGradeSectionProps {
  activeSubmissionId: string | null;
  onGenerate: () => Promise<PreGradeDraft>;
  onConfirm: (draft: PreGradeDraft) => void;
}

const RedPenPreGradeSection = memo(function RedPenPreGradeSection({
  activeSubmissionId,
  onGenerate,
  onConfirm,
}: RedPenPreGradeSectionProps) {
  const renderPreGradeDraft = useCallback(
    (
      draft: PreGradeDraft,
      updateDraft: (updater: (prev: PreGradeDraft) => PreGradeDraft) => void,
    ) => (
      <div className="space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Label htmlFor="pregrade-draft-score" className="text-xs font-bold text-ink">
              建议得分（满分 {draft.maxScore}）
            </Label>
            {(draft.analyzedImageCount ?? 0) > 0 ? (
              <Badge variant="outline" className="text-xs">
                视觉识图 {draft.analyzedImageCount} 页
              </Badge>
            ) : null}
          </div>
          <Input
            id="pregrade-draft-score"
            type="number"
            min={0}
            max={draft.maxScore}
            value={draft.suggestedScore}
            data-testid="grading-pregrade-score-input"
            onChange={(e) =>
              updateDraft((prev) => ({
                ...prev,
                suggestedScore: Math.max(
                  0,
                  Math.min(prev.maxScore, Number(e.target.value) || 0),
                ),
              }))
            }
            className="h-8 w-24 text-right font-mono tabular-nums"
          />
        </div>

        {draft.strengths.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-ink-muted">答卷亮点：</span>
            {draft.strengths.slice(0, 3).map((s, idx) => (
              <Badge key={idx} variant="secondary" className="text-xs">
                {s}
              </Badge>
            ))}
          </div>
        ) : null}

        {draft.rubricScores.length > 0 ? (
          <div className="space-y-1.5 rounded-sm border border-line-soft bg-paper/70 p-2">
            <p className="font-hand text-xs font-bold text-ink">量规分项建议</p>
            {draft.rubricScores.map((item, idx) => (
              <div key={`${item.criterion}-${idx}`} className="flex items-center justify-between gap-2">
                <span className="truncate text-ink-soft">{item.criterion}</span>
                <div className="flex items-center gap-1">
                  <Input
                    type="number"
                    min={0}
                    max={item.maxPoints}
                    value={item.score}
                    onChange={(e) => {
                      const nextVal = Math.max(
                        0,
                        Math.min(item.maxPoints, Number(e.target.value) || 0),
                      );
                      updateDraft((prev) => {
                        const nextRubric = prev.rubricScores.map((r, i) =>
                          i === idx ? { ...r, score: nextVal } : r,
                        );
                        const sum = nextRubric.reduce((acc, r) => acc + r.score, 0);
                        return {
                          ...prev,
                          rubricScores: nextRubric,
                          suggestedScore: Math.min(prev.maxScore, sum),
                        };
                      });
                    }}
                    className="h-7 w-16 text-right font-mono text-xs tabular-nums"
                  />
                  <span className="text-ink-muted">/ {item.maxPoints}</span>
                </div>
              </div>
            ))}
          </div>
        ) : null}

        <div className="space-y-1">
          <Label htmlFor="pregrade-draft-feedback" className="text-xs font-bold text-ink">
            建议评语草稿
          </Label>
          <Textarea
            id="pregrade-draft-feedback"
            rows={3}
            value={draft.feedback}
            data-testid="grading-pregrade-feedback-input"
            onChange={(e) => updateDraft((prev) => ({ ...prev, feedback: e.target.value }))}
            className="text-xs"
          />
        </div>
      </div>
    ),
    [],
  );

  return (
    <div className="space-y-2">
      <InlineStructuredDraftShell<PreGradeDraft>
        key={`pregrade-${activeSubmissionId ?? "none"}`}
        title="AI 智能预批草稿"
        description="可直接在下方微调建议得分、分项分值与评语，点击「确认落位」写入红笔批改框"
        triggerLabel="AI 智能预批"
        confirmLabel="确认落位到评分框"
        loadingLabel="正在结合答卷与量规生成预批草稿..."
        disabled={!activeSubmissionId}
        seed={`pregrade-draft-${activeSubmissionId ?? "none"}`}
        testIdPrefix="grading-pregrade-draft"
        onGenerate={onGenerate}
        onConfirm={onConfirm}
        renderDraft={renderPreGradeDraft}
      />
    </div>
  );
});

interface RedPenCommentBankPopoverProps {
  commentTemplates: TeacherCommentTemplate[];
  onCommentTemplatesChange: RedPenGradingPanelProps["onCommentTemplatesChange"];
  guardWrite: (actionLabel: string) => boolean;
  hasFeedback: boolean;
  getCurrentFeedback: () => string;
  onInsertComment: (text: string) => void;
  onOpenCommentLibrary?: () => void;
}

const RedPenCommentBankPopover = memo(function RedPenCommentBankPopover({
  commentTemplates,
  onCommentTemplatesChange,
  guardWrite,
  hasFeedback,
  getCurrentFeedback,
  onInsertComment,
  onOpenCommentLibrary,
}: RedPenCommentBankPopoverProps) {
  const [commentSearch, setCommentSearch] = useState("");
  const [commentCategoryFilter, setCommentCategoryFilter] = useState("all");
  const [creatingCommentOpen, setCreatingCommentOpen] = useState(false);
  const [newCommentCategory, setNewCommentCategory] = useState("鼓励肯定");
  const [newCommentContent, setNewCommentContent] = useState("");
  const [newCommentPinned, setNewCommentPinned] = useState(false);
  const [savingNewComment, setSavingNewComment] = useState(false);
  const [collectingCurrentComment, setCollectingCurrentComment] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentCategory, setEditingCommentCategory] = useState("");
  const [editingCommentContent, setEditingCommentContent] = useState("");
  const [mutatingCommentId, setMutatingCommentId] = useState<string | null>(null);

  const commentCategoryOptions = useMemo(() => {
    const set = new Set<string>();
    for (const tpl of commentTemplates) {
      if (tpl.category?.trim()) set.add(tpl.category.trim());
    }
    return Array.from(set);
  }, [commentTemplates]);

  const sortedFilteredComments = useMemo(
    () =>
      filterCommentTemplates(
        sortCommentTemplates(commentTemplates),
        commentSearch,
        commentCategoryFilter,
      ),
    [commentCategoryFilter, commentSearch, commentTemplates],
  );

  const handleCollectCurrentFeedback = async () => {
    if (!guardWrite("收藏当前红笔评语")) return;
    const content = getCurrentFeedback().trim();
    if (!content) {
      toast.warning("请先在下方输入红笔评语后再收藏");
      return;
    }
    setCollectingCurrentComment(true);
    try {
      const res = await createCommentTemplateApi({
        category: commentCategoryFilter !== "all" ? commentCategoryFilter : "鼓励肯定",
        content,
        isPinned: false,
      });
      onCommentTemplatesChange((prev) =>
        sortCommentTemplates([res.template, ...prev.filter((item) => item.id !== res.template.id)]),
      );
      toast.success("已收藏当前红笔评语至云端评语库");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "收藏评语失败，请重试");
    } finally {
      setCollectingCurrentComment(false);
    }
  };

  const handleCreateInlineComment = async () => {
    if (!guardWrite("新建红笔评语")) return;
    const content = newCommentContent.trim();
    if (!content) {
      toast.warning("请输入评语正文");
      return;
    }
    setSavingNewComment(true);
    try {
      const res = await createCommentTemplateApi({
        category: newCommentCategory.trim() || "鼓励肯定",
        content,
        isPinned: newCommentPinned,
      });
      onCommentTemplatesChange((prev) =>
        sortCommentTemplates([res.template, ...prev.filter((item) => item.id !== res.template.id)]),
      );
      setNewCommentContent("");
      setNewCommentPinned(false);
      setCreatingCommentOpen(false);
      toast.success("已新增评语模板");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "新增评语失败，请重试");
    } finally {
      setSavingNewComment(false);
    }
  };

  const handleTogglePinComment = async (tpl: TeacherCommentTemplate) => {
    if (!guardWrite("置顶评语模板")) return;
    setMutatingCommentId(tpl.id);
    try {
      const res = await updateCommentTemplateApi(tpl.id, {
        category: tpl.category,
        content: tpl.content,
        isPinned: !tpl.isPinned,
      });
      onCommentTemplatesChange((prev) =>
        sortCommentTemplates(prev.map((item) => (item.id === res.template.id ? res.template : item))),
      );
      toast.success(res.template.isPinned ? "已置顶该评语" : "已取消置顶");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新置顶状态失败");
    } finally {
      setMutatingCommentId(null);
    }
  };

  const handleStartEditComment = (tpl: TeacherCommentTemplate) => {
    setEditingCommentId(tpl.id);
    setEditingCommentCategory(tpl.category || "鼓励肯定");
    setEditingCommentContent(tpl.content);
  };

  const handleSaveEditComment = async (tpl: TeacherCommentTemplate) => {
    if (!guardWrite("编辑评语模板")) return;
    const content = editingCommentContent.trim();
    if (!content) {
      toast.warning("评语正文不能为空");
      return;
    }
    setMutatingCommentId(tpl.id);
    try {
      const res = await updateCommentTemplateApi(tpl.id, {
        category: editingCommentCategory.trim() || tpl.category || "general",
        content,
        isPinned: tpl.isPinned,
      });
      onCommentTemplatesChange((prev) =>
        sortCommentTemplates(prev.map((item) => (item.id === res.template.id ? res.template : item))),
      );
      setEditingCommentId(null);
      toast.success("已更新评语模板");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新评语模板失败，请重试");
    } finally {
      setMutatingCommentId(null);
    }
  };

  const handleDeleteComment = async (tpl: TeacherCommentTemplate) => {
    if (!guardWrite("删除评语模板")) return;
    setMutatingCommentId(tpl.id);
    try {
      await deleteCommentTemplateApi(tpl.id);
      onCommentTemplatesChange((prev) => prev.filter((item) => item.id !== tpl.id));
      if (editingCommentId === tpl.id) {
        setEditingCommentId(null);
      }
      toast.success("已删除该评语模板");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除评语模板失败");
    } finally {
      setMutatingCommentId(null);
    }
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-testid="grading-comment-bank-trigger"
        >
          <MessageSquareQuote className="size-3.5" />
          <span>评语库</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        data-testid="grading-comment-bank-popover"
        className="w-96 max-w-[calc(100vw-2rem)] space-y-2.5 p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-hand text-sm font-bold text-ink">常用红笔评语库</p>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={collectingCurrentComment || !hasFeedback}
              data-testid="comment-bank-collect-current-btn"
              onClick={() => void handleCollectCurrentFeedback()}
            >
              {collectingCurrentComment ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <BookmarkPlus className="size-3" />
              )}
              <span>收藏当前评语</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant={creatingCommentOpen ? "secondary" : "ghost"}
              data-testid="comment-bank-toggle-create-btn"
              onClick={() => setCreatingCommentOpen((prev) => !prev)}
            >
              <Plus className="size-3.5" />
              <span>新建</span>
            </Button>
            {onOpenCommentLibrary ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                data-testid="comment-bank-open-library-btn"
                onClick={onOpenCommentLibrary}
              >
                <Layers className="size-3" />
                <span>管理库</span>
              </Button>
            ) : null}
          </div>
        </div>

        {creatingCommentOpen ? (
          <div
            data-testid="comment-bank-inline-create-form"
            className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-2.5"
          >
            <div className="flex items-center gap-2">
              <Input
                value={newCommentCategory}
                onChange={(e) => setNewCommentCategory(e.target.value)}
                placeholder="分类（如：鼓励肯定）"
                aria-label="新建评语分类"
                data-testid="comment-bank-create-category"
                className="h-8 flex-1 text-xs"
              />
              <Button
                type="button"
                size="xs"
                variant={newCommentPinned ? "default" : "outline"}
                onClick={() => setNewCommentPinned((prev) => !prev)}
              >
                <Pin className="size-3" />
                <span>{newCommentPinned ? "已置顶" : "置顶"}</span>
              </Button>
            </div>
            <Textarea
              rows={2}
              value={newCommentContent}
              onChange={(e) => setNewCommentContent(e.target.value)}
              placeholder="输入可复用的红笔评语正文..."
              aria-label="新建评语正文"
              data-testid="comment-bank-create-content"
              className="text-xs"
            />
            <div className="flex items-center justify-end gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={savingNewComment}
                onClick={() => setCreatingCommentOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={savingNewComment}
                data-testid="comment-bank-create-submit"
                onClick={() => void handleCreateInlineComment()}
              >
                {savingNewComment ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Check className="size-3" />
                )}
                <span>{savingNewComment ? "保存中..." : "保存至云端"}</span>
              </Button>
            </div>
          </div>
        ) : null}

        {commentTemplates.length > 0 ? (
          <div className="space-y-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
              <Input
                value={commentSearch}
                onChange={(e) => setCommentSearch(e.target.value)}
                placeholder="搜索评语关键词或分类..."
                data-testid="comment-bank-search-input"
                className="h-8 pl-8 text-xs"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant={commentCategoryFilter === "all" ? "default" : "ghost"}
                data-testid="comment-bank-cat-all"
                onClick={() => setCommentCategoryFilter("all")}
              >
                全部 ({commentTemplates.length})
              </Button>
              {commentCategoryOptions.map((cat) => (
                <Button
                  key={cat}
                  type="button"
                  size="xs"
                  variant={commentCategoryFilter === cat ? "default" : "ghost"}
                  onClick={() => setCommentCategoryFilter(cat)}
                >
                  {formatCommentCategoryLabel(cat)}
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        <ScrollArea className="max-h-64 pr-1">
          {commentTemplates.length === 0 ? (
            <div className="space-y-1.5" data-testid="comment-bank-fallback-list">
              <p className="text-xs text-ink-muted">
                暂无云端评语，以下为快捷示例（点击插入，新建或收藏后将自动同步至云端）：
              </p>
              {DEFAULT_FALLBACK_COMMENTS.map((text, i) => (
                <Button
                  key={i}
                  type="button"
                  variant="ghost"
                  onClick={() => onInsertComment(text)}
                  className="h-auto w-full justify-start rounded-sm px-2 py-1.5 text-left font-sans text-xs font-normal whitespace-normal text-ink hover:bg-paper-shade"
                >
                  {text}
                </Button>
              ))}
            </div>
          ) : sortedFilteredComments.length === 0 ? (
            <p className="py-6 text-center text-xs text-ink-muted">
              当前筛选条件下暂无匹配评语
            </p>
          ) : (
            <div className="space-y-1.5" data-testid="comment-bank-cloud-list">
              {sortedFilteredComments.map((tpl) => {
                const isEditing = editingCommentId === tpl.id;
                const isBusy = mutatingCommentId === tpl.id;
                if (isEditing) {
                  return (
                    <div
                      key={tpl.id}
                      data-testid={`comment-bank-edit-row-${tpl.id}`}
                      className="space-y-1.5 rounded-sm border border-line bg-paper-shade/40 p-2"
                    >
                      <Input
                        value={editingCommentCategory}
                        onChange={(e) => setEditingCommentCategory(e.target.value)}
                        placeholder="分类标签"
                        className="h-7 text-xs"
                      />
                      <Textarea
                        rows={2}
                        value={editingCommentContent}
                        onChange={(e) => setEditingCommentContent(e.target.value)}
                        className="text-xs"
                      />
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={isBusy}
                          onClick={() => setEditingCommentId(null)}
                        >
                          <X className="size-3" />
                          <span>取消</span>
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          disabled={isBusy}
                          data-testid={`comment-bank-save-edit-${tpl.id}`}
                          onClick={() => void handleSaveEditComment(tpl)}
                        >
                          {isBusy ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            <Check className="size-3" />
                          )}
                          <span>保存</span>
                        </Button>
                      </div>
                    </div>
                  );
                }
                return (
                  <div
                    key={tpl.id}
                    data-testid={`comment-bank-item-${tpl.id}`}
                    className="group flex items-start gap-1 rounded-sm border border-line-soft/60 bg-paper/60 p-1.5 hover:bg-paper-shade/50"
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => onInsertComment(tpl.content)}
                      className="h-auto min-w-0 flex-1 flex-col items-start justify-start gap-1 rounded-sm px-1.5 py-1 text-left font-sans text-xs font-normal whitespace-normal text-ink hover:bg-transparent"
                    >
                      <span className="leading-relaxed">{tpl.content}</span>
                      <span className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                        {tpl.isPinned ? (
                          <Badge variant="secondary" className="px-1.5 py-0 text-xs">
                            置顶
                          </Badge>
                        ) : null}
                        <span>{formatCommentCategoryLabel(tpl.category)}</span>
                      </span>
                    </Button>
                    <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={isBusy}
                        aria-label={tpl.isPinned ? "取消置顶" : "置顶评语"}
                        data-testid={`comment-bank-pin-${tpl.id}`}
                        className="h-7 w-7 p-0 text-ink-muted hover:text-ink"
                        onClick={() => void handleTogglePinComment(tpl)}
                      >
                        {tpl.isPinned ? (
                          <PinOff className="size-3.5 text-ink-you" />
                        ) : (
                          <Pin className="size-3.5" />
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={isBusy}
                        aria-label="编辑评语"
                        data-testid={`comment-bank-edit-${tpl.id}`}
                        className="h-7 w-7 p-0 text-ink-muted hover:text-ink"
                        onClick={() => handleStartEditComment(tpl)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={isBusy}
                        aria-label="删除评语"
                        data-testid={`comment-bank-delete-${tpl.id}`}
                        className="h-7 w-7 p-0 text-ink-muted hover:text-red"
                        onClick={() => void handleDeleteComment(tpl)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
});

interface RedPenFeedbackSectionProps {
  activeSubmissionId: string | null;
  activeSubmissionStudentName: string | null;
  assignmentTitleZh: string;
  currentUserId?: string;
  maxScore: number;
  stampScore: number;
  feedbackInput: string;
  onFeedbackChange: (next: string) => void;
  commentTemplates: TeacherCommentTemplate[];
  onCommentTemplatesChange: RedPenGradingPanelProps["onCommentTemplatesChange"];
  guardWrite: (actionLabel: string) => boolean;
  getCurrentFeedback: () => string;
  onInsertComment: (text: string) => void;
  onOpenCommentLibrary?: () => void;
  commentDraftSlot?: ReactNode;
}

const RedPenFeedbackSection = memo(function RedPenFeedbackSection({
  activeSubmissionId,
  activeSubmissionStudentName,
  assignmentTitleZh,
  currentUserId,
  maxScore,
  stampScore,
  feedbackInput,
  onFeedbackChange,
  commentTemplates,
  onCommentTemplatesChange,
  guardWrite,
  getCurrentFeedback,
  onInsertComment,
  onOpenCommentLibrary,
  commentDraftSlot,
}: RedPenFeedbackSectionProps) {
  const feedbackTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <Label htmlFor="redpen-feedback" className="text-xs font-bold text-ink">
          红笔评语
        </Label>
        <div className="flex flex-wrap items-center gap-1">
          <RedPenCommentBankPopover
            commentTemplates={commentTemplates}
            onCommentTemplatesChange={onCommentTemplatesChange}
            guardWrite={guardWrite}
            hasFeedback={Boolean(feedbackInput.trim())}
            getCurrentFeedback={getCurrentFeedback}
            onInsertComment={onInsertComment}
            onOpenCommentLibrary={onOpenCommentLibrary}
          />
        </div>
      </div>
      {commentDraftSlot}
      <InlineTextAssistTrigger
        key={`grading-feedback-assist-${activeSubmissionId ?? "none"}`}
        role="teacher"
        scenario="grading_feedback"
        value={feedbackInput}
        onChange={onFeedbackChange}
        targetRef={feedbackTextareaRef}
        userId={currentUserId}
        disabled={!activeSubmissionId}
        contextHint={
          activeSubmissionId
            ? `作业:《${assignmentTitleZh}》 · 学生:${activeSubmissionStudentName ?? ""} · 得分:${stampScore}/${maxScore}`
            : undefined
        }
        testIdPrefix="grading-feedback-assist"
      />
      <Textarea
        ref={feedbackTextareaRef}
        id="redpen-feedback"
        rows={4}
        value={feedbackInput}
        onChange={(e) => onFeedbackChange(e.target.value)}
        placeholder="写下鼓励与订正要点（⌘/Ctrl+Enter 快速保存，J/K 切换下一份答卷）..."
      />
    </>
  );
});

interface RedPenQuestionScoresSectionProps {
  questions: AssignmentQuestion[];
  questionScoresMap: Record<string, number>;
  maxScore: number;
  onQuestionScoreChange: (questionId: string, nextVal: number) => void;
  onSyncQuestionScores: () => void;
}

const RedPenQuestionScoresSection = memo(function RedPenQuestionScoresSection({
  questions,
  questionScoresMap,
  maxScore,
  onQuestionScoreChange,
  onSyncQuestionScores,
}: RedPenQuestionScoresSectionProps) {
  return (
    <div
      className="space-y-2 rounded-sm border border-line-soft bg-paper/70 p-2.5"
      data-testid="grading-question-scores-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold text-ink">
          逐题打分（已汇总 {computeQuestionScoresTotal(questions, questionScoresMap)} / {maxScore}{" "}
          分）
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-6 px-2 text-xs text-ink-you"
          data-testid="grading-question-scores-sync-btn"
          onClick={onSyncQuestionScores}
        >
          汇总至总分
        </Button>
      </div>
      <div className="space-y-1.5">
        {questions.map((q, qIdx) => {
          const qMax = Number(q.points) > 0 ? Number(q.points) : 10;
          const qVal = questionScoresMap[q.id] ?? 0;
          return (
            <div key={q.id} className="flex items-center justify-between gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate text-ink-soft" title={q.prompt}>
                第 {qIdx + 1} 题 · {q.prompt}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <Input
                  type="number"
                  min={0}
                  max={qMax}
                  step={0.5}
                  data-testid={`grading-q-score-${q.id}`}
                  value={qVal}
                  onChange={(e) => {
                    const nextVal = Math.max(0, Math.min(qMax, Number(e.target.value) || 0));
                    onQuestionScoreChange(q.id, nextVal);
                  }}
                  className="h-7 w-16 text-right font-mono text-xs tabular-nums"
                />
                <span className="w-10 text-right text-ink-muted tabular-nums">/ {qMax}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});

interface RedPenWrongQuestionsSectionProps {
  questions: AssignmentQuestion[];
  wrongQuestionIds: string[];
  aiSuggestedWrongQuestionIds: string[];
  onAdoptAiSuggested: () => void;
  onToggleWrongQuestion: (questionId: string) => void;
}

const RedPenWrongQuestionsSection = memo(function RedPenWrongQuestionsSection({
  questions,
  wrongQuestionIds,
  aiSuggestedWrongQuestionIds,
  onAdoptAiSuggested,
  onToggleWrongQuestion,
}: RedPenWrongQuestionsSectionProps) {
  return (
    <div
      className="space-y-2 rounded-sm border border-line-soft bg-paper/70 p-2.5"
      data-testid="grading-wrong-questions-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="text-xs font-bold text-ink">
          标记错题入库（已选 {wrongQuestionIds.length} 题）
        </span>
        {aiSuggestedWrongQuestionIds.length > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-xs text-ink-you"
            data-testid="grading-adopt-ai-wrong-questions-btn"
            onClick={onAdoptAiSuggested}
          >
            <Sparkles className="size-3" />
            <span>采纳 AI 建议错题 ({aiSuggestedWrongQuestionIds.length})</span>
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {questions.map((q, qIdx) => {
          const selected = wrongQuestionIds.includes(q.id);
          const aiSuggested = aiSuggestedWrongQuestionIds.includes(q.id);
          return (
            <Button
              key={q.id}
              type="button"
              size="sm"
              variant={selected ? "destructive" : "outline"}
              className="h-7 gap-1 px-2 text-xs"
              data-testid={`grading-wrong-question-chip-${q.id}`}
              onClick={() => onToggleWrongQuestion(q.id)}
            >
              <span>第 {qIdx + 1} 题</span>
              {aiSuggested && !selected ? (
                <span className="text-xs opacity-75">AI建议</span>
              ) : null}
            </Button>
          );
        })}
      </div>
    </div>
  );
});

interface RedPenVoiceFeedbackSectionProps {
  hasActiveSubmission: boolean;
  savedVoiceFeedbackKey: string | null;
  savedVoiceFeedbackDurationSec: number | null;
  recordedVoice: RecordedVoicePayload | null;
  clearSavedVoice: boolean;
  savingGrade: boolean;
  onClearSavedVoice: () => void;
  onRecordedVoiceChange: (next: RecordedVoicePayload | null) => void;
}

const RedPenVoiceFeedbackSection = memo(function RedPenVoiceFeedbackSection({
  hasActiveSubmission,
  savedVoiceFeedbackKey,
  savedVoiceFeedbackDurationSec,
  recordedVoice,
  clearSavedVoice,
  savingGrade,
  onClearSavedVoice,
  onRecordedVoiceChange,
}: RedPenVoiceFeedbackSectionProps) {
  return (
    <div
      className="space-y-1.5 rounded-sm border border-line-soft bg-paper/70 p-2.5"
      data-testid="grading-voice-feedback-section"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-ink">口述语音评语（可选）</span>
        {savedVoiceFeedbackKey && !clearSavedVoice && !recordedVoice ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 gap-1 px-1.5 text-xs text-ink-muted hover:text-red"
            data-testid="grading-voice-clear-saved-btn"
            onClick={onClearSavedVoice}
          >
            <Trash2 className="size-3" />
            <span>移除已保存语音</span>
          </Button>
        ) : null}
      </div>
      {savedVoiceFeedbackKey && !clearSavedVoice && !recordedVoice ? (
        <VoiceAudioBubble
          src={buildStorageDownloadUrl(savedVoiceFeedbackKey, "inline")}
          durationSec={savedVoiceFeedbackDurationSec}
          compact
          testId="grading-saved-voice-player"
        />
      ) : null}
      <VoiceRecorderBar
        value={recordedVoice}
        onChange={onRecordedVoiceChange}
        disabled={savingGrade || !hasActiveSubmission}
        filenamePrefix="voice-feedback"
        compact
        testIdPrefix="grading-voice-recorder"
      />
    </div>
  );
});

interface RedPenCommentThreadsSectionProps {
  assignmentId: string;
  allowComments: boolean;
  submissionId: string | null;
  submissionStudentName: string | null;
  guardWrite: (actionLabel: string) => boolean;
  onAssignmentAllowCommentsChanged: (next: boolean) => void;
}

const RedPenCommentThreadsSection = memo(function RedPenCommentThreadsSection({
  assignmentId,
  allowComments,
  submissionId,
  submissionStudentName,
  guardWrite,
  onAssignmentAllowCommentsChanged,
}: RedPenCommentThreadsSectionProps) {
  return (
    <>
      {/* 学生提交私密评论流（仅任课教师与提交学生可见） */}
      {submissionId ? (
        <ClassCommentThread
          key={`sub-cmt-${submissionId}`}
          targetType="submission"
          targetId={submissionId}
          variant="teacher"
          title={`师生私密评论 · ${submissionStudentName ?? ""}`}
          subtitle="一对一复核评分与过程反馈，回复后将自动推送站内提醒给该生。"
          defaultExpanded
          guardWrite={guardWrite}
          testIdPrefix="teacher-sub-private-comments"
        />
      ) : null}

      {/* 作业公开答疑评论流（含快捷开关与置顶/已解答管理） */}
      <ClassCommentThread
        key={`asg-cmt-${assignmentId}`}
        targetType="assignment"
        targetId={assignmentId}
        variant="teacher"
        title="作业公开答疑"
        subtitle="全班学生均可查看的题干答疑区，可随时开关评论、置顶精华解答或软删除不当留言。"
        defaultExpanded={false}
        allowToggleComments
        initialAllowComments={allowComments}
        onAllowCommentsChanged={onAssignmentAllowCommentsChanged}
        guardWrite={guardWrite}
        testIdPrefix="teacher-asg-public-comments"
      />
    </>
  );
});

const RedPenGradingPanel = memo(function RedPenGradingPanel({
  gradingAssignment,
  activeSubmission,
  activeClassId: _activeClassId,
  currentUserId,
  commentTemplates,
  onCommentTemplatesChange,
  guardWrite,
  gradingDraftCacheRef,
  saveGradeActionRef,
  onReturnForRevision,
  onOpenReleaseDialog,
  onSubmissionGraded,
  onAllowCommentsChanged,
  onOpenCommentLibrary,
  commentDraftSlot,
}: RedPenGradingPanelProps) {
  const [returnPopoverOpen, setReturnPopoverOpen] = useState(false);
  const [returnReasonDraft, setReturnReasonDraft] = useState("请补充关键推导步骤后重新提交。");
  const [returningSubmission, setReturningSubmission] = useState(false);
  const maxScore = gradingAssignment.maxScore || 100;
  const subId = activeSubmission?.id ?? null;

  const getInitialSnapshot = (): GradingDraftSnapshot => {
    if (subId) {
      const cached = gradingDraftCacheRef.current.get(subId);
      if (cached) return cached;
    }
    return buildInitialGradingDraft(activeSubmission, maxScore);
  };

  const initial = getInitialSnapshot();
  const [syncedSubId, setSyncedSubId] = useState<string | null>(subId);
  const [scoreInput, setScoreInput] = useState<number>(initial.scoreInput);
  const [feedbackInput, setFeedbackInput] = useState<string>(initial.feedbackInput);
  const [recordedVoice, setRecordedVoice] = useState<RecordedVoicePayload | null>(
    initial.recordedVoice,
  );
  const [clearSavedVoice, setClearSavedVoice] = useState<boolean>(initial.clearSavedVoice);
  const [rubricScores, setRubricScores] = useState<Record<string, number>>(initial.rubricScores);
  const [savingGrade, setSavingGrade] = useState(false);
  const [wrongQuestionIds, setWrongQuestionIds] = useState<string[]>([]);
  const [aiSuggestedWrongQuestionIds, setAiSuggestedWrongQuestionIds] = useState<string[]>([]);
  const [questionScoresMap, setQuestionScoresMap] = useState<Record<string, number>>(() =>
    buildInitialQuestionScoresMap(gradingAssignment.questions, activeSubmission),
  );
  const [questionScoresTouched, setQuestionScoresTouched] = useState(
    Boolean(activeSubmission?.questionScores && activeSubmission.questionScores.length > 0),
  );

  const feedbackInputRef = useRef(feedbackInput);
  feedbackInputRef.current = feedbackInput;
  const rubricScoresRef = useRef(rubricScores);
  rubricScoresRef.current = rubricScores;
  const questionScoresMapRef = useRef(questionScoresMap);
  questionScoresMapRef.current = questionScoresMap;

  // Sync local grading form when switching between submissions
  const prevSubIdRef = useRef<string | null>(subId);
  useEffect(() => {
    if (prevSubIdRef.current === subId) return;
    prevSubIdRef.current = subId;
    const next =
      (subId ? gradingDraftCacheRef.current.get(subId) : undefined) ??
      buildInitialGradingDraft(activeSubmission, maxScore);
    setSyncedSubId(subId);
    setScoreInput(next.scoreInput);
    setFeedbackInput(next.feedbackInput);
    setRecordedVoice(next.recordedVoice);
    setClearSavedVoice(next.clearSavedVoice);
    setRubricScores(next.rubricScores);
    setWrongQuestionIds([]);
    setAiSuggestedWrongQuestionIds([]);
    setQuestionScoresMap(
      buildInitialQuestionScoresMap(gradingAssignment.questions, activeSubmission),
    );
    setQuestionScoresTouched(
      Boolean(activeSubmission?.questionScores && activeSubmission.questionScores.length > 0),
    );
  }, [subId, activeSubmission, gradingAssignment.questions, maxScore, gradingDraftCacheRef]);

  // Keep lightweight ref cache in sync so crossing 1024px breakpoint never loses unsaved draft
  useEffect(() => {
    if (!subId) return;
    gradingDraftCacheRef.current.set(subId, {
      scoreInput,
      feedbackInput,
      recordedVoice,
      clearSavedVoice,
      rubricScores,
    });
  }, [
    subId,
    scoreInput,
    feedbackInput,
    recordedVoice,
    clearSavedVoice,
    rubricScores,
    gradingDraftCacheRef,
  ]);

  const handleSaveGrade = useCallback(async () => {
    if (!activeSubmission || !gradingAssignment) return;
    if (!guardWrite("保存红笔批改成绩")) return;
    setSavingGrade(true);
    try {
      const rubricPayload =
        gradingAssignment.rubric && gradingAssignment.rubric.length > 0
          ? gradingAssignment.rubric.map((r) => ({
              criterion: r.criterion,
              score: rubricScores[r.criterion] ?? Math.round(r.maxPoints * 0.85),
              maxPoints: r.maxPoints,
            }))
          : undefined;
      let voiceFeedbackKey: string | null | undefined = undefined;
      let voiceFeedbackMime: string | null | undefined = undefined;
      let voiceFeedbackDurationSec: number | null | undefined = undefined;
      let clearVoiceFeedback = false;

      if (recordedVoice) {
        const uploaded = await uploadStorageFile({
          file: recordedVoice.file,
          category: "homework",
          scopeId: currentUserId || "teacher",
        });
        voiceFeedbackKey = uploaded.object.key;
        voiceFeedbackMime = uploaded.object.contentType || recordedVoice.mime;
        voiceFeedbackDurationSec = recordedVoice.durationSec;
      } else if (clearSavedVoice) {
        clearVoiceFeedback = true;
      }

      const questionScoresPayload =
        questionScoresTouched &&
        gradingAssignment.questions &&
        gradingAssignment.questions.length > 0
          ? buildQuestionScoresPayload(gradingAssignment.questions, questionScoresMap)
          : undefined;

      const gradedRes = await gradeSubmission(
        activeSubmission.id,
        {
          score: scoreInput,
          feedback: feedbackInput.trim(),
          voiceFeedbackKey,
          voiceFeedbackMime,
          voiceFeedbackDurationSec,
          clearVoiceFeedback,
          rubricScores: rubricPayload,
          questionScores: questionScoresPayload,
          wrongQuestionIds: wrongQuestionIds.length > 0 ? wrongQuestionIds : undefined,
        },
        { offlineLabel: `批改「${activeSubmission.studentName}」作业（${scoreInput} 分）` },
      );
      const nextVoiceKey =
        gradedRes.submission?.voiceFeedbackKey !== undefined
          ? gradedRes.submission.voiceFeedbackKey
          : clearVoiceFeedback
            ? null
            : voiceFeedbackKey ?? activeSubmission.voiceFeedbackKey ?? null;
      const nextVoiceMime =
        gradedRes.submission?.voiceFeedbackMime !== undefined
          ? gradedRes.submission.voiceFeedbackMime
          : clearVoiceFeedback
            ? null
            : voiceFeedbackMime ?? activeSubmission.voiceFeedbackMime ?? null;
      const nextVoiceDur =
        gradedRes.submission?.voiceFeedbackDurationSec !== undefined
          ? gradedRes.submission.voiceFeedbackDurationSec
          : clearVoiceFeedback
            ? null
            : voiceFeedbackDurationSec ?? activeSubmission.voiceFeedbackDurationSec ?? null;

      if (recordedVoice?.previewUrl) {
        URL.revokeObjectURL(recordedVoice.previewUrl);
      }
      setRecordedVoice(null);
      setClearSavedVoice(false);
      gradingDraftCacheRef.current.delete(activeSubmission.id);
      onSubmissionGraded(activeSubmission.id, {
        score: scoreInput,
        feedback: feedbackInput.trim(),
        voiceFeedbackKey: nextVoiceKey,
        voiceFeedbackMime: nextVoiceMime,
        voiceFeedbackDurationSec: nextVoiceDur,
        ...(questionScoresPayload ? { questionScores: questionScoresPayload } : {}),
        status: "graded",
      });
      toast.success(`已用红笔批改「${activeSubmission.studentName}」：${scoreInput} 分`);
    } catch (err) {
      if (isOfflineQueuedError(err)) {
        toast.info(err.message);
        return;
      }
      toast.error(err instanceof Error ? err.message : "保存批改失败");
    } finally {
      setSavingGrade(false);
    }
  }, [
    activeSubmission,
    clearSavedVoice,
    currentUserId,
    feedbackInput,
    gradingAssignment,
    gradingDraftCacheRef,
    guardWrite,
    onSubmissionGraded,
    questionScoresMap,
    questionScoresTouched,
    recordedVoice,
    rubricScores,
    scoreInput,
    wrongQuestionIds,
  ]);

  useEffect(() => {
    saveGradeActionRef.current = handleSaveGrade;
    return () => {
      if (saveGradeActionRef.current === handleSaveGrade) {
        saveGradeActionRef.current = null;
      }
    };
  }, [handleSaveGrade, saveGradeActionRef]);

  const handleGeneratePreGradeDraft = useCallback(async (): Promise<PreGradeDraft> => {
    if (!activeSubmission || !gradingAssignment) {
      throw new Error("请先选择一份学生答卷");
    }
    if (!guardWrite("请求 AI 智能预批草稿")) {
      throw new Error("当前为体验沙盒模式，请登录后使用 AI 智能预批");
    }
    const aiConfig = getActiveProviderRequestConfig(loadClientAISettings(currentUserId));
    const res = await requestAIGradeSuggestion(activeSubmission.id, aiConfig);
    if (!res.suggestion) {
      throw new Error("未获取到 AI 预批建议，请重试");
    }
    return buildPreGradeDraft(res.suggestion, gradingAssignment.maxScore || 100);
  }, [activeSubmission, currentUserId, gradingAssignment, guardWrite]);

  const handleConfirmPreGradeDraft = useCallback(
    (draft: PreGradeDraft) => {
      const boundedScore = Math.max(0, Math.min(maxScore, Math.round(draft.suggestedScore)));
      setScoreInput(boundedScore);
      if (draft.rubricScores.length > 0) {
        const nextMap: Record<string, number> = { ...rubricScoresRef.current };
        for (const item of draft.rubricScores) {
          nextMap[item.criterion] = Math.max(0, Math.min(item.maxPoints, Math.round(item.score)));
        }
        rubricScoresRef.current = nextMap;
        setRubricScores(nextMap);
      }
      if (draft.feedback.trim()) {
        setFeedbackInput(draft.feedback.trim());
      }
      if (draft.suggestedWrongQuestionIds && draft.suggestedWrongQuestionIds.length > 0) {
        setAiSuggestedWrongQuestionIds(draft.suggestedWrongQuestionIds);
      }
      toast.success(`已落位 AI 预批草稿：${boundedScore} 分与红笔评语`);
    },
    [maxScore],
  );

  const handleRubricScoreChange = useCallback(
    (criterion: string, nextVal: number) => {
      const nextMap = { ...rubricScoresRef.current, [criterion]: nextVal };
      rubricScoresRef.current = nextMap;
      setRubricScores(nextMap);
      const sum = (gradingAssignment.rubric ?? []).reduce(
        (acc, item) => acc + (nextMap[item.criterion] ?? Math.round(item.maxPoints * 0.85)),
        0,
      );
      setScoreInput(Math.min(maxScore, sum));
    },
    [gradingAssignment.rubric, maxScore],
  );

  const getCurrentFeedback = useCallback(() => feedbackInputRef.current, []);

  const handleInsertComment = useCallback((text: string) => {
    setFeedbackInput((prev) => (prev ? `${prev}\n${text}` : text));
  }, []);

  const handleQuestionScoreChange = useCallback(
    (questionId: string, nextVal: number) => {
      setQuestionScoresTouched(true);
      const updated = { ...questionScoresMapRef.current, [questionId]: nextVal };
      questionScoresMapRef.current = updated;
      setQuestionScoresMap(updated);
      const summed = Math.min(
        maxScore,
        computeQuestionScoresTotal(gradingAssignment.questions, updated),
      );
      setScoreInput(summed);
    },
    [gradingAssignment.questions, maxScore],
  );

  const handleSyncQuestionScores = useCallback(() => {
    const total = Math.min(
      maxScore,
      computeQuestionScoresTotal(gradingAssignment.questions, questionScoresMapRef.current),
    );
    setQuestionScoresTouched(true);
    setScoreInput(total);
  }, [gradingAssignment.questions, maxScore]);

  const handleAdoptAiWrongQuestions = useCallback(() => {
    setWrongQuestionIds(aiSuggestedWrongQuestionIds);
  }, [aiSuggestedWrongQuestionIds]);

  const handleToggleWrongQuestion = useCallback((questionId: string) => {
    setWrongQuestionIds((prev) =>
      prev.includes(questionId) ? prev.filter((id) => id !== questionId) : [...prev, questionId],
    );
  }, []);

  const handleClearSavedVoice = useCallback(() => {
    setClearSavedVoice(true);
  }, []);

  const handleRecordedVoiceChange = useCallback((next: RecordedVoicePayload | null) => {
    setRecordedVoice(next);
    if (next) setClearSavedVoice(false);
  }, []);

  const handlePublicAllowCommentsChanged = useCallback(
    (next: boolean) => {
      onAllowCommentsChanged(gradingAssignment.id, next);
    },
    [gradingAssignment.id, onAllowCommentsChanged],
  );

  const deferredScoreInput = useDeferredValue(scoreInput);
  const deferredSyncedSubId = useDeferredValue(syncedSubId);
  const stampScore = deferredSyncedSubId === syncedSubId ? deferredScoreInput : scoreInput;
  const stampSeed = `score-stamp-${activeSubmission?.id ?? gradingAssignment.id}`;
  const scorePercent = Math.round((scoreInput / maxScore) * 100);
  const stampText = `${stampScore}/${maxScore}`;

  return (
    <div className="flex h-full flex-col gap-4 pl-1">
      <StickyNote color="pink" seed="redpen-grading-note" tilt={false} className="w-full max-w-none space-y-4">
        <StickyNoteTitle className="flex items-center justify-between gap-2">
          <span className="font-hand text-lg font-bold text-red">红笔批改便签</span>
          <Stamp
            text={stampText}
            shape="round"
            ink="red"
            size={64}
            tilt={-8}
            seed={stampSeed}
          />
        </StickyNoteTitle>

        <StickyNoteContent className="space-y-4">
          {/* 分数滑块 + 数字输入 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="redpen-score" className="text-xs font-bold text-ink">
                红笔总分（满分 {maxScore}）
              </Label>
              <span className="font-mono text-sm font-bold tabular-nums text-red">
                {scoreInput} 分 ({scorePercent}%)
              </span>
            </div>
            <div className="flex items-center gap-3">
              <Slider
                value={[scoreInput]}
                max={maxScore}
                step={1}
                onValueChange={(vals) => setScoreInput(vals[0] ?? 0)}
                className="flex-1"
              />
              <Input
                id="redpen-score"
                type="number"
                min={0}
                max={maxScore}
                value={scoreInput}
                onChange={(e) => setScoreInput(Math.max(0, Math.min(maxScore, Number(e.target.value) || 0)))}
                className="w-20 text-right font-mono tabular-nums"
              />
            </div>
          </div>

          {/* 量规分项打分 */}
          {gradingAssignment.rubric && gradingAssignment.rubric.length > 0 ? (
            <RedPenRubricSection
              rubric={gradingAssignment.rubric}
              rubricScores={rubricScores}
              onRubricScoreChange={handleRubricScoreChange}
            />
          ) : null}

          {/* AI 智能预批原位结构化草稿 */}
          <RedPenPreGradeSection
            activeSubmissionId={subId}
            onGenerate={handleGeneratePreGradeDraft}
            onConfirm={handleConfirmPreGradeDraft}
          />

          {/* 红笔评语 + 原位 AI 起草/选区改写/差异对比 + 评语库 Popover + 逐题/错题/语音子区 */}
          <div className="space-y-1.5">
            <RedPenFeedbackSection
              activeSubmissionId={subId}
              activeSubmissionStudentName={activeSubmission?.studentName ?? null}
              assignmentTitleZh={gradingAssignment.titleZh}
              currentUserId={currentUserId}
              maxScore={maxScore}
              stampScore={stampScore}
              feedbackInput={feedbackInput}
              onFeedbackChange={setFeedbackInput}
              commentTemplates={commentTemplates}
              onCommentTemplatesChange={onCommentTemplatesChange}
              guardWrite={guardWrite}
              getCurrentFeedback={getCurrentFeedback}
              onInsertComment={handleInsertComment}
              onOpenCommentLibrary={onOpenCommentLibrary}
              commentDraftSlot={commentDraftSlot}
            />

            {/* 逐题打分与总分自动汇总（支持混合卷客观题保留 + 主观题逐题赋分） */}
            {gradingAssignment.questions && gradingAssignment.questions.length > 0 ? (
              <RedPenQuestionScoresSection
                questions={gradingAssignment.questions}
                questionScoresMap={questionScoresMap}
                maxScore={maxScore}
                onQuestionScoreChange={handleQuestionScoreChange}
                onSyncQuestionScores={handleSyncQuestionScores}
              />
            ) : null}

            {/* 标记错题入库（结构化题单时可用，供扫卷与主观题精准收录错题本） */}
            {gradingAssignment.questions && gradingAssignment.questions.length > 0 ? (
              <RedPenWrongQuestionsSection
                questions={gradingAssignment.questions}
                wrongQuestionIds={wrongQuestionIds}
                aiSuggestedWrongQuestionIds={aiSuggestedWrongQuestionIds}
                onAdoptAiSuggested={handleAdoptAiWrongQuestions}
                onToggleWrongQuestion={handleToggleWrongQuestion}
              />
            ) : null}

            {/* 语音批改评语录制与试听 */}
            <RedPenVoiceFeedbackSection
              hasActiveSubmission={Boolean(activeSubmission)}
              savedVoiceFeedbackKey={activeSubmission?.voiceFeedbackKey ?? null}
              savedVoiceFeedbackDurationSec={activeSubmission?.voiceFeedbackDurationSec ?? null}
              recordedVoice={recordedVoice}
              clearSavedVoice={clearSavedVoice}
              savingGrade={savingGrade}
              onClearSavedVoice={handleClearSavedVoice}
              onRecordedVoiceChange={handleRecordedVoiceChange}
            />
          </div>
        </StickyNoteContent>

        <StickyNoteFooter className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <div className="flex items-center gap-1.5">
            <Popover
              open={returnPopoverOpen}
              onOpenChange={(nextOpen) => {
                setReturnPopoverOpen(nextOpen);
                if (nextOpen) {
                  setReturnReasonDraft(
                    feedbackInput.trim() || "请补充关键推导步骤后重新提交。",
                  );
                }
              }}
            >
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!activeSubmission}
                  data-testid="grading-return-revision-trigger"
                >
                  <RotateCcw className="size-3.5" />
                  <span>退回重做</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-80 space-y-2.5 p-3"
                data-testid="grading-return-revision-popover"
              >
                <div className="space-y-0.5">
                  <p className="font-hand text-sm font-bold text-ink">
                    退回重做 · {activeSubmission?.studentName}
                  </p>
                  <p className="text-xs text-ink-muted">
                    已自动带入当前红笔评语，点选下方标签可快速追加订正要求。
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {RETURN_REVISION_QUICK_CHIPS.map((chip) => (
                    <Button
                      key={chip}
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-xs"
                      onClick={() =>
                        setReturnReasonDraft((prev) => {
                          const trimmed = prev.trim();
                          if (!trimmed) return chip;
                          if (trimmed.includes(chip)) return trimmed;
                          return `${trimmed}；${chip}`;
                        })
                      }
                    >
                      {chip}
                    </Button>
                  ))}
                </div>
                <Textarea
                  rows={3}
                  data-testid="grading-return-revision-input"
                  value={returnReasonDraft}
                  onChange={(e) => setReturnReasonDraft(e.target.value)}
                  placeholder="填写退回重做的具体订正要求..."
                  className="text-xs"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={returningSubmission}
                    onClick={() => setReturnPopoverOpen(false)}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    data-testid="grading-return-revision-confirm-btn"
                    disabled={returningSubmission || !returnReasonDraft.trim()}
                    onClick={() => {
                      setReturningSubmission(true);
                      void onReturnForRevision(returnReasonDraft.trim())
                        .then((ok) => {
                          if (ok) {
                            setReturnPopoverOpen(false);
                          }
                        })
                        .finally(() => {
                          setReturningSubmission(false);
                        });
                    }}
                  >
                    {returningSubmission ? "退回中..." : "确认退回"}
                  </Button>
                </div>
              </PopoverContent>
            </Popover>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={onOpenReleaseDialog}
            >
              <Send className="size-3.5" />
              <span>发布成绩</span>
            </Button>
          </div>
          <Button
            type="button"
            size="sm"
            disabled={savingGrade || !activeSubmission}
            onClick={() => void handleSaveGrade()}
          >
            <CheckCircle2 className="size-4" />
            <span>{savingGrade ? "保存中..." : "保存红笔批改 (⌘↵)"}</span>
          </Button>
        </StickyNoteFooter>
      </StickyNote>

      <RedPenCommentThreadsSection
        assignmentId={gradingAssignment.id}
        allowComments={gradingAssignment.allowComments ?? true}
        submissionId={activeSubmission?.id ?? null}
        submissionStudentName={activeSubmission?.studentName ?? null}
        guardWrite={guardWrite}
        onAssignmentAllowCommentsChanged={handlePublicAllowCommentsChanged}
      />
    </div>
  );
});

export { RedPenGradingPanel };

export function TeacherAssignmentsView({
  classes,
  initialAssignments,
  selectedClassId,
  currentUserId,
  currentUserRole,
  schoolId,
  initialGradingAssignmentId,
  initialGradingStudentId,
  gradingReturnTab,
  onReturnFromGrading,
  onClearInitialGrading,
  initialAction,
  onClearInitialAction,
  pendingAssignmentDraft,
  onClearPendingAssignmentDraft,
  onStartRemediationLesson,
  pendingAgentPrefill,
  onClearPendingPrefill,
  pendingEntityFocus,
  onClearEntityFocus,
}: TeacherAssignmentsViewProps) {
  const { guardWrite } = useRoleSandboxWriteGuard("教师");
  const isDesktopSplit = useMediaQuery("(min-width: 1024px)");
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );
  const isSubstituteReadOnly = isSubstituteClassRole(activeClass?.myRole);

  // Directory state
  const [assignments, setAssignments] = useState<AssignmentItem[]>(initialAssignments);
  const [loadingList, setLoadingList] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [assignmentViewMode, setAssignmentViewMode] = useState<"list" | "calendar">("list");
  const [readOnlyPreviewAssignment, setReadOnlyPreviewAssignment] = useState<AssignmentItem | null>(
    null,
  );

  const teacherCalendarItems = useMemo<CalendarAssignmentItem[]>(
    () =>
      assignments
        .filter((a) => Boolean(a.dueAt))
        .map((a) => {
          const statusMap: Record<string, { zh: string; en: string }> = {
            published: { zh: "已发布", en: "Published" },
            draft: { zh: "草稿", en: "Draft" },
            closed: { zh: "已截止", en: "Closed" },
          };
          const labels = statusMap[a.status] ?? { zh: a.status, en: a.status };
          const dueMs = new Date(a.dueAt).getTime();
          const isOverdue = a.status === "published" && !Number.isNaN(dueMs) && dueMs < Date.now();
          return {
            id: a.id,
            titleZh: a.titleZh || a.titleEn,
            titleEn: a.titleEn,
            subject: activeClass?.subject || "学科",
            classId: a.classId,
            className: activeClass?.className,
            dueAt: a.dueAt,
            status: a.status,
            statusLabelZh: labels.zh,
            statusLabelEn: labels.en,
            isCompleted: a.status === "closed",
            isOverdue,
            scoreLabel:
              typeof a.submittedCount === "number"
                ? `${a.submittedCount} 已交`
                : undefined,
          };
        }),
    [assignments, activeClass],
  );

  // Unified Create / Edit Assignment Sheet Drawer trigger state (form states isolated in AssignmentEditorDrawer)
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorSession, setEditorSession] = useState<AssignmentEditorSession>({
    nonce: 0,
    editingAsg: null,
    initialSlot: "none",
  });

  // Delete Assignment AlertDialog & Module Recycle Bin Sheet
  const [deleteTarget, setDeleteTarget] = useState<AssignmentItem | null>(null);
  const [recycleBinOpen, setRecycleBinOpen] = useState(false);

  // Split-Screen Red-Pen Grading State (high-frequency inputs isolated in RedPenGradingPanel)
  const [gradingAssignment, setGradingAssignment] = useState<AssignmentItem | null>(null);
  const [submissions, setSubmissions] = useState<SubmissionItem[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [subFilter, setSubFilter] = useState<"all" | "pending" | "graded">("all");
  const [activeSubId, setActiveSubId] = useState<string | null>(null);
  const [commentTemplates, setCommentTemplates] = useState<TeacherCommentTemplate[]>([]);
  const [versions, setVersions] = useState<SubmissionVersionItem[]>([]);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [expandedVersionIds, setExpandedVersionIds] = useState<Record<string, boolean>>({});
  const [releaseDialogOpen, setReleaseDialogOpen] = useState(false);
  const [paperScanOpen, setPaperScanOpen] = useState(false);
  const [batchPreGrading, setBatchPreGrading] = useState(false);
  const [batchPreGradeProgress, setBatchPreGradeProgress] = useState("");
  const [classWorksheetOpen, setClassWorksheetOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<ShareLinkDialogTarget | null>(null);
  const [classWorksheetItems, setClassWorksheetItems] = useState<PrintWorksheetItemSnapshot[]>([]);
  const [loadingClassWorksheet, setLoadingClassWorksheet] = useState(false);
  const [bankRefreshNonce, setBankRefreshNonce] = useState(0);
  const [rubricManagerOpen, setRubricManagerOpen] = useState(false);
  const [rubricManagerDefaultTab, setRubricManagerDefaultTab] = useState<"rubrics" | "comments">(
    "rubrics",
  );
  const [rubricTemplatesRefreshNonce, setRubricTemplatesRefreshNonce] = useState(0);
  const [commentTemplateDraftOpen, setCommentTemplateDraftOpen] = useState(false);
  const [commentTemplateDraftTitle, setCommentTemplateDraftTitle] = useState("");
  const [commentTemplateDraftContent, setCommentTemplateDraftContent] = useState("");
  const [commentTemplateDraftCategory, setCommentTemplateDraftCategory] = useState("鼓励肯定");
  const [savingCommentDraft, setSavingCommentDraft] = useState(false);
  const consumedPrefillNonceRef = useRef<number>(0);
  const consumedFocusNonceRef = useRef<number>(0);

  const gradingDraftCacheRef = useRef<Map<string, GradingDraftSnapshot>>(new Map());
  const saveGradeActionRef = useRef<(() => Promise<void>) | null>(null);
  const batchPreGradeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      batchPreGradeAbortRef.current?.abort();
      batchPreGradeAbortRef.current = null;
    };
  }, [gradingAssignment?.id]);

  const loadAssignments = useCallback(async (classId: string) => {
    if (!classId) return;
    setLoadingList(true);
    try {
      const res = await listClassAssignments(classId);
      setAssignments(res.assignments ?? []);
    } catch {
      // keep initialAssignments fallback
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    if (activeClass?.id) {
      void loadAssignments(activeClass.id);
    }
  }, [activeClass?.id, loadAssignments]);

  useEffect(() => {
    if (!isSubstituteReadOnly) return;
    setGradingAssignment(null);
    setEditorOpen(false);
    setDeleteTarget(null);
    setRecycleBinOpen(false);
    if (statusFilter === "draft") {
      setStatusFilter("all");
    }
  }, [isSubstituteReadOnly, statusFilter]);

  const openGradingWorkbench = useCallback(
    async (asg: AssignmentItem, targetStudentId?: string | null) => {
      if (isSubstituteReadOnly) {
        setReadOnlyPreviewAssignment(asg);
        return;
      }
      gradingDraftCacheRef.current.clear();
      setGradingAssignment(asg);
      setLoadingSubs(true);
      setVersions([]);
      setVersionsOpen(false);
      setExpandedVersionIds({});
      if (targetStudentId) {
        setSubFilter("all");
      }
      try {
        const [subsRes, tplRes] = await Promise.allSettled([
          listAssignmentSubmissions(asg.id),
          listCommentTemplatesApi(),
        ]);
        if (subsRes.status === "fulfilled") {
          const list = subsRes.value.submissions ?? [];
          setSubmissions(list);
          if (list.length > 0) {
            const matchedByStudent = targetStudentId
              ? list.find((s) => s.studentUserId === targetStudentId)
              : undefined;
            if (targetStudentId && !matchedByStudent) {
              toast.info(`该生暂未提交在线答卷，已为您打开《${asg.titleZh}》批改工作台`);
            }
            const first =
              matchedByStudent ?? list.find((s) => s.status !== "graded") ?? list[0];
            setActiveSubId(first.id);
          } else {
            setActiveSubId(null);
            if (targetStudentId) {
              toast.info(`《${asg.titleZh}》暂无在线提交答卷`);
            }
          }
        }
        if (tplRes.status === "fulfilled") {
          setCommentTemplates(tplRes.value.templates ?? []);
        }
      } finally {
        setLoadingSubs(false);
      }
    },
    [isSubstituteReadOnly],
  );

  // Support deep link from Overview / Gradebook -> Grading (with optional studentId)
  useEffect(() => {
    if (isSubstituteReadOnly) {
      if (initialGradingAssignmentId) {
        onClearInitialGrading?.();
      }
      return;
    }
    if (initialGradingAssignmentId && assignments.length > 0) {
      const found = assignments.find((a) => a.id === initialGradingAssignmentId);
      if (found) {
        void openGradingWorkbench(found, initialGradingStudentId);
        onClearInitialGrading?.();
      }
    }
  }, [
    initialGradingAssignmentId,
    initialGradingStudentId,
    isSubstituteReadOnly,
    assignments,
    openGradingWorkbench,
    onClearInitialGrading,
  ]);

  const filteredAssignments = useMemo(() => {
    const base = isSubstituteReadOnly
      ? assignments.filter((a) => a.status !== "draft")
      : assignments;
    if (statusFilter === "all") return base;
    return base.filter((a) => a.status === statusFilter);
  }, [assignments, isSubstituteReadOnly, statusFilter]);

  const filteredSubmissions = useMemo(() => {
    if (subFilter === "pending") return submissions.filter((s) => s.status !== "graded");
    if (subFilter === "graded") return submissions.filter((s) => s.status === "graded");
    return submissions;
  }, [submissions, subFilter]);

  const activeSubmission = useMemo(
    () => submissions.find((s) => s.id === activeSubId) ?? filteredSubmissions[0] ?? null,
    [submissions, activeSubId, filteredSubmissions],
  );

  const assignmentsAssistantInput = useMemo<TeacherViewAssistantContextInput>(() => {
    const pendingSubmissionCount = submissions.filter((s) => s.status !== "graded").length;
    return {
      view: "assignments",
      activeClass: activeClass
        ? {
            id: activeClass.id,
            className: activeClass.className,
            subject: activeClass.subject,
            studentCount: activeClass.studentCount,
          }
        : null,
      statusFilter,
      assignmentCount: assignments.length,
      gradingAssignment: gradingAssignment
        ? {
            id: gradingAssignment.id,
            title: gradingAssignment.titleZh,
            maxScore: gradingAssignment.maxScore,
          }
        : null,
      activeSubmission: activeSubmission
        ? {
            id: activeSubmission.id,
            studentId: activeSubmission.studentUserId,
            studentName: activeSubmission.studentName,
            status: activeSubmission.status,
            score: activeSubmission.score,
          }
        : null,
      submissionFilter: subFilter,
      submissionCount: submissions.length,
      pendingSubmissionCount,
    };
  }, [
    activeClass,
    activeSubmission,
    assignments.length,
    gradingAssignment,
    statusFilter,
    subFilter,
    submissions,
  ]);
  useTeacherViewAssistantContext(assignmentsAssistantInput);

  const selectSubmission = useCallback((sub: SubmissionItem) => {
    setActiveSubId(sub.id);
    setVersions([]);
    setVersionsOpen(false);
    setExpandedVersionIds({});
  }, []);

  const handleSubmissionGraded = useCallback(
    (submissionId: string, patch: Partial<SubmissionItem>) => {
      setSubmissions((prev) =>
        prev.map((s) => (s.id === submissionId ? { ...s, ...patch } : s)),
      );
    },
    [],
  );

  const handleAllowCommentsChanged = useCallback((assignmentId: string, next: boolean) => {
    setGradingAssignment((prev) =>
      prev && prev.id === assignmentId ? { ...prev, allowComments: next } : prev,
    );
    setAssignments((prev) =>
      prev.map((a) => (a.id === assignmentId ? { ...a, allowComments: next } : a)),
    );
  }, []);

  const handleOpenReleaseDialog = useCallback(() => {
    setReleaseDialogOpen(true);
  }, []);

  const handleOpenCommentLibrary = useCallback(() => {
    setRubricManagerDefaultTab("comments");
    setRubricManagerOpen(true);
  }, []);

  // Keyboard shortcuts: J / K switch submissions, Cmd/Ctrl+Enter save grade
  useEffect(() => {
    if (!gradingAssignment) return;
    function onKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void saveGradeActionRef.current?.();
        return;
      }
      if (tag === "input" || tag === "textarea") return;
      if (filteredSubmissions.length === 0) return;
      const idx = filteredSubmissions.findIndex((s) => s.id === activeSubmission?.id);
      if (e.key.toLowerCase() === "j") {
        const next = filteredSubmissions[(idx + 1) % filteredSubmissions.length];
        if (next) selectSubmission(next);
      } else if (e.key.toLowerCase() === "k") {
        const prev =
          filteredSubmissions[(idx - 1 + filteredSubmissions.length) % filteredSubmissions.length];
        if (prev) selectSubmission(prev);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [gradingAssignment, filteredSubmissions, activeSubmission, selectSubmission]);

  const handleLoadVersions = async () => {
    if (!activeSubmission) return;
    setVersionsOpen((prev) => !prev);
    if (versions.length > 0) return;
    try {
      const res = await listSubmissionVersions(activeSubmission.id);
      setVersions(res.versions ?? []);
    } catch {
      setVersions([]);
    }
  };

  const handleReleaseGrades = async () => {
    if (!gradingAssignment || !guardWrite("公开发布作业成绩")) return;
    try {
      await releaseAssignmentGrades(gradingAssignment.id);
      toast.success(`已向学生与家长正式发布《${gradingAssignment.titleZh}》成绩`);
      setReleaseDialogOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发布成绩失败");
    }
  };

  const handleReturnForRevision = useCallback(
    async (reason: string): Promise<boolean> => {
      if (!activeSubmission || !guardWrite("退回学生重做")) return false;
      const trimmed = reason.trim();
      try {
        await returnSubmissionForRevision(activeSubmission.id, trimmed);
        setSubmissions((prev) =>
          prev.map((s) =>
            s.id === activeSubmission.id ? { ...s, status: "returned", returnReason: trimmed } : s,
          ),
        );
        toast.success(`已退回「${activeSubmission.studentName}」重做`);
        return true;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "退回失败");
        return false;
      }
    },
    [activeSubmission, guardWrite],
  );

  const openUnifiedCreateDrawer = useCallback((initialSlot: AssignmentDrawerSlot = "none") => {
    setEditorSession((prev) => ({
      nonce: prev.nonce + 1,
      editingAsg: null,
      initialSlot,
    }));
    setEditorOpen(true);
  }, []);

  // Support deep action from ⌘K command center
  useEffect(() => {
    if (initialAction === "create-assignment") {
      if (!isSubstituteReadOnly) {
        setGradingAssignment(null);
        openUnifiedCreateDrawer("none");
      }
      onClearInitialAction?.();
    }
  }, [initialAction, isSubstituteReadOnly, onClearInitialAction, openUnifiedCreateDrawer]);

  // Consume cross-tab LessonPlanToAssignmentDraft from TeacherWorkbench bus
  useEffect(() => {
    if (!pendingAssignmentDraft) return;
    if (!isSubstituteReadOnly) {
      setGradingAssignment(null);
      setEditorSession((prev) => ({
        nonce: prev.nonce + 1,
        editingAsg: null,
        initialSlot: "none",
        prefillDraft: pendingAssignmentDraft,
      }));
      setEditorOpen(true);
    }
    onClearPendingAssignmentDraft?.();
  }, [isSubstituteReadOnly, onClearPendingAssignmentDraft, pendingAssignmentDraft]);

  // 消费全局助手作业发布、校本题库收录与评语模板预填草稿
  useEffect(() => {
    if (
      !pendingAgentPrefill ||
      consumedPrefillNonceRef.current === pendingAgentPrefill.nonce
    ) {
      return;
    }
    const draft = pendingAgentPrefill.draftParams ?? {};
    if (pendingAgentPrefill.formKey === "assignment") {
      consumedPrefillNonceRef.current = pendingAgentPrefill.nonce;
      if (!isSubstituteReadOnly) {
        const prefillDraft = buildAssignmentPrefillDraftFromAgent(draft, {
          fallbackClassId: activeClass?.id,
          entityLabel: pendingAgentPrefill.entityLabel,
        });
        setGradingAssignment(null);
        setEditorSession((prev) => ({
          nonce: prev.nonce + 1,
          editingAsg: null,
          initialSlot: "none",
          prefillDraft,
        }));
        setEditorOpen(true);
      }
      onClearPendingPrefill?.(pendingAgentPrefill.nonce);
      return;
    }
    if (pendingAgentPrefill.formKey === "question_bank_collect") {
      consumedPrefillNonceRef.current = pendingAgentPrefill.nonce;
      if (!isSubstituteReadOnly) {
        const kpList = Array.isArray(draft.knowledgePoints)
          ? draft.knowledgePoints.filter(
              (item): item is string => typeof item === "string" && item.trim().length > 0,
            )
          : [];
        const searchHint =
          kpList[0] ||
          (typeof draft.keyword === "string" && draft.keyword.trim()) ||
          (typeof draft.subjectCode === "string" && draft.subjectCode.trim()) ||
          "";
        setGradingAssignment(null);
        setEditorSession((prev) => ({
          nonce: prev.nonce + 1,
          editingAsg: null,
          initialSlot: "bank",
          initialBankSearchQuery: searchHint,
        }));
        setEditorOpen(true);
      }
      onClearPendingPrefill?.(pendingAgentPrefill.nonce);
      return;
    }
    if (pendingAgentPrefill.formKey === "comment_template") {
      consumedPrefillNonceRef.current = pendingAgentPrefill.nonce;
      if (!isSubstituteReadOnly) {
        setCommentTemplateDraftTitle(
          (typeof draft.title === "string" && draft.title.trim()) ||
            pendingAgentPrefill.entityLabel ||
            "高频红笔评语草稿",
        );
        setCommentTemplateDraftContent(
          (typeof draft.content === "string" && draft.content.trim()) ||
            (typeof draft.body === "string" && draft.body.trim()) ||
            "",
        );
        setCommentTemplateDraftCategory(
          (typeof draft.category === "string" && draft.category.trim()) || "鼓励肯定",
        );
        setCommentTemplateDraftOpen(true);
      }
      onClearPendingPrefill?.(pendingAgentPrefill.nonce);
    }
  }, [activeClass?.id, isSubstituteReadOnly, onClearPendingPrefill, pendingAgentPrefill]);

  // 消费来源深链定位到具体作业与学生批改
  useEffect(() => {
    if (
      !pendingEntityFocus ||
      consumedFocusNonceRef.current === pendingEntityFocus.nonce
    ) {
      return;
    }
    const targetAsgId =
      pendingEntityFocus.assignmentId ||
      (pendingEntityFocus.entityType === "assignment" ? pendingEntityFocus.entityId : undefined);
    if (!targetAsgId) {
      consumedFocusNonceRef.current = pendingEntityFocus.nonce;
      onClearEntityFocus?.(pendingEntityFocus.nonce);
      return;
    }
    if (assignments.length === 0) return;
    const found = assignments.find((a) => a.id === targetAsgId);
    consumedFocusNonceRef.current = pendingEntityFocus.nonce;
    if (found) {
      void openGradingWorkbench(found, pendingEntityFocus.studentId ?? null);
    }
    onClearEntityFocus?.(pendingEntityFocus.nonce);
  }, [assignments, onClearEntityFocus, openGradingWorkbench, pendingEntityFocus]);

  useAgentWorkspaceRefresh(["assignments", "question_bank", "comment_templates"], (detail) => {
    const domains = new Set(detail.domains);
    if (domains.has("assignments")) {
      if (activeClass?.id) {
        void loadAssignments(activeClass.id);
      }
      if (gradingAssignment?.id) {
        void listAssignmentSubmissions(gradingAssignment.id)
          .then((res) => setSubmissions(res.submissions ?? []))
          .catch(() => {});
      }
    }
    if (domains.has("comment_templates")) {
      void listCommentTemplatesApi()
        .then((res) => setCommentTemplates(res.templates ?? []))
        .catch(() => {});
    }
    if (domains.has("question_bank")) {
      setBankRefreshNonce((n) => n + 1);
    }
  });

  // Question Analytics Sheet state & One-Click Collect to School Question Bank
  const [questionAnalyticsOpen, setQuestionAnalyticsOpen] = useState(false);
  const [loadingQuestionAnalytics, setLoadingQuestionAnalytics] = useState(false);
  const [questionAnalyticsData, setQuestionAnalyticsData] =
    useState<AssignmentQuestionAnalyticsResponse | null>(null);

  const handleOpenQuestionAnalytics = useCallback(async (asg: AssignmentItem) => {
    setQuestionAnalyticsOpen(true);
    setLoadingQuestionAnalytics(true);
    setQuestionAnalyticsData(null);
    try {
      const res = await getAssignmentQuestionAnalyticsApi(asg.id);
      setQuestionAnalyticsData(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载逐题得分率分析失败");
    } finally {
      setLoadingQuestionAnalytics(false);
    }
  }, []);

  const handleStartRemediationFromAnalytics = useCallback(
    (targetQuestion?: QuestionAnalyticsItem) => {
      if (!questionAnalyticsData || !onStartRemediationLesson) return;
      const ctx = buildQuestionAnalyticsRemediationContext(
        questionAnalyticsData,
        targetQuestion,
        activeClass?.id,
      );
      setQuestionAnalyticsOpen(false);
      onStartRemediationLesson(ctx);
    },
    [activeClass?.id, onStartRemediationLesson, questionAnalyticsData],
  );

  const handleCollectToSchoolBank = useCallback(
    async (asg: AssignmentItem) => {
      if (!guardWrite("一键收录至校本题库")) return;
      try {
        const res = await collectQuestionsFromAssignmentApi({
          assignmentId: asg.id,
          subjectCode: activeClass?.subject || undefined,
          gradeLevel: activeClass?.gradeLevel ?? null,
          knowledgePoints: asg.knowledgePoints,
          questions: asg.questions && asg.questions.length > 0 ? asg.questions : undefined,
        });
        toast.success(`已成功收录 ${res.count ?? res.questions?.length ?? 0} 道题目至校本题库`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "收录至校本题库失败");
      }
    },
    [activeClass?.gradeLevel, activeClass?.subject, guardWrite],
  );

  const openEditEditor = useCallback((asg: AssignmentItem) => {
    setEditorSession((prev) => ({
      nonce: prev.nonce + 1,
      editingAsg: asg,
      initialSlot: "none",
    }));
    setEditorOpen(true);
  }, []);

  const handleRemindMissing = useCallback(
    async (asg: AssignmentItem) => {
      if (!guardWrite("一键催交未交作业")) return;
      try {
        const res = await remindMissingSubmissions(asg.id);
        toast.success(`已向 ${res.remindedCount ?? 0} 位未交学生发送温和提醒`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "催交失败");
      }
    },
    [guardWrite],
  );

  const handleOpenGradingCard = useCallback(
    (asg: AssignmentItem) => {
      void openGradingWorkbench(asg);
    },
    [openGradingWorkbench],
  );

  const handleRequestDeleteCard = useCallback((asg: AssignmentItem) => {
    setDeleteTarget(asg);
  }, []);

  const openCloneDialogForCard = useCallback((asg: AssignmentItem) => {
    setEditorSession((prev) => ({
      nonce: prev.nonce + 1,
      editingAsg: null,
      initialSlot: "reuse",
      reuseSourceAssignment: asg,
    }));
    setEditorOpen(true);
  }, []);

  const handleDeleteAssignment = async () => {
    if (!deleteTarget || !activeClass || !guardWrite("删除作业")) return;
    try {
      await deleteAssignment(deleteTarget.id);
      toast.success("已将作业移入回收站");
      setDeleteTarget(null);
      await loadAssignments(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  const handleBatchAiPreGrade = async (sourceList?: SubmissionItem[]) => {
    if (!gradingAssignment || !guardWrite("批量 AI 预批")) return;
    const pool = sourceList ?? submissions;
    const targets = pool.filter(
      (s) =>
        s.id &&
        !s.id.startsWith("pending_") &&
        (s.status === "submitted" || s.status === "late" || s.submissionSource === "paper_scan") &&
        s.status !== "graded",
    );
    if (targets.length === 0) {
      toast.info("当前没有待预批的线上或纸质扫卷提交记录");
      return;
    }
    batchPreGradeAbortRef.current?.abort();
    const controller = new AbortController();
    batchPreGradeAbortRef.current = controller;

    setBatchPreGrading(true);
    setBatchPreGradeProgress(`预批中 (0/${targets.length})`);
    let succeeded = 0;
    try {
      const providerConfig = getActiveProviderRequestConfig(loadClientAISettings());
      await runWithConcurrency(
        targets,
        async (sub, _idx, signal) => {
          const res = await requestAIGradeSuggestion(
            sub.id,
            {
              ...providerConfig,
              locale: "zh-CN",
            },
            signal,
          );
          return { subId: sub.id, suggestion: res.suggestion };
        },
        {
          concurrency: 4,
          signal: controller.signal,
          onProgress: (completed, total, result) => {
            if (controller.signal.aborted) return;
            setBatchPreGradeProgress(`预批中 (${completed}/${total})`);
            if (result.status === "fulfilled") {
              succeeded += 1;
              const { subId, suggestion } = result.value;
              setSubmissions((prev) =>
                prev.map((item) =>
                  item.id === subId
                    ? {
                        ...item,
                        aiSuggestedScore: suggestion.suggestedScore,
                        aiFeedback: suggestion,
                      }
                    : item,
                ),
              );
            }
          },
        },
      );
      if (controller.signal.aborted) return;
      if (succeeded > 0) {
        toast.success(`已完成 ${succeeded}/${targets.length} 份答卷的 AI 预批，可逐份复核后放分入库`);
      } else {
        toast.info("视觉预批服务暂未配置或已降级，请直接进行人工红笔批改");
      }
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return;
      toast.error(err instanceof Error ? err.message : "批量 AI 预批失败");
    } finally {
      if (batchPreGradeAbortRef.current === controller) {
        batchPreGradeAbortRef.current = null;
        setBatchPreGrading(false);
        setBatchPreGradeProgress("");
      }
    }
  };

  const handleOpenClassMistakesWorksheet = async () => {
    if (!activeClass?.id) {
      toast.error("请先选择一个教学班级");
      return;
    }
    setLoadingClassWorksheet(true);
    try {
      const res = await fetchClassMistakesAnalyticsApi(activeClass.id, { limit: 30 });
      const mapped: PrintWorksheetItemSnapshot[] = (res.frequentMistakes ?? []).map((fm) => ({
        id: fm.id,
        subject: fm.subject || activeClass.subject || "综合",
        knowledgePoint: fm.knowledgePoint,
        questionText: fm.questionText,
        correctAnswer: fm.correctAnswer || "",
        errorReasons: fm.errorReasons ?? [],
        difficulty: fm.difficulty,
        studentRatio: fm.studentRatio,
        mistakeCount: fm.mistakeCount,
      }));
      setClassWorksheetItems(mapped);
      setClassWorksheetOpen(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载班级高频错题失败");
    } finally {
      setLoadingClassWorksheet(false);
    }
  };

  // ==================== 分屏红笔批改工作台 ====================
  if (gradingAssignment) {
    const pendingCount = submissions.filter((s) => s.status !== "graded").length;

    const leftPane = (
      <div className="flex h-full flex-col gap-4 pr-1">
        {/* 提交队列条 */}
        <Paper stock="slip" edge="cut" tilt={false} seed="grading-queue-strip" className="p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-hand text-sm font-bold text-ink">
                学生提交队列 ({submissions.length})
              </span>
              <Tally count={Math.min(pendingCount, 20)} size="sm" tone="red" seed="grading-pending-tally" />
            </div>
            <div
              role="group"
              aria-label="按批改状态筛选提交"
              data-testid="teacher-grading-submission-filter"
              className="inline-flex flex-wrap items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/60 p-0.5"
            >
              {(
                [
                  { value: "all" as const, label: "全部" },
                  { value: "pending" as const, label: `待批(${pendingCount})` },
                  { value: "graded" as const, label: "已批" },
                ] as const
              ).map((item) => (
                <Button
                  key={item.value}
                  type="button"
                  size="sm"
                  variant={subFilter === item.value ? "default" : "ghost"}
                  aria-pressed={subFilter === item.value}
                  onClick={() => setSubFilter(item.value)}
                  className="h-7 px-2.5 text-xs"
                >
                  {item.label}
                </Button>
              ))}
            </div>
          </div>

          <ScrollArea className="mt-3 max-h-36">
            <div className="flex flex-wrap gap-2 pb-1">
              {filteredSubmissions.map((sub) => {
                const isSelected = sub.id === activeSubmission?.id;
                return (
                  <Button
                    key={sub.id}
                    type="button"
                    size="sm"
                    variant={isSelected ? "default" : "outline"}
                    onClick={() => selectSubmission(sub)}
                    className="gap-1.5"
                  >
                    <span>{sub.studentName}</span>
                    {sub.submissionSource === "paper_scan" ? (
                      <Badge
                        variant="outline"
                        className={
                          isSelected
                            ? "border-paper/50 bg-paper/15 text-xs text-paper"
                            : "text-xs"
                        }
                      >
                        纸质扫卷
                      </Badge>
                    ) : null}
                    {sub.status === "graded" ? (
                      <Badge
                        variant="secondary"
                        className={
                          isSelected
                            ? "border-paper/45 bg-paper/20 tabular-nums text-xs text-paper"
                            : "tabular-nums text-xs"
                        }
                      >
                        {sub.score}分
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        className={
                          isSelected
                            ? "border-paper/55 bg-paper/15 font-semibold text-xs text-paper"
                            : "text-xs"
                        }
                      >
                        待批
                      </Badge>
                    )}
                  </Button>
                );
              })}
            </div>
          </ScrollArea>
        </Paper>

        {/* 学生答卷活页纸 */}
        {loadingSubs ? (
          <WorkbenchSectionSkeleton rows={2} seed="teacher-skeleton-sheet" />
        ) : !activeSubmission ? (
          <Empty seed="grading-empty-sub">
            <EmptyHeader>
              <EmptyMedia doodle="pencil" size={56} />
              <EmptyTitle>当前筛选下暂无学生答卷</EmptyTitle>
              <EmptyDescription>等待学生提交，或切换上方提交状态标签查看。</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Paper
            stock="paper"
            rules="ruled"
            fastener="clip"
            seed={`student-paper-${activeSubmission.id}`}
            className="flex-1 space-y-4 p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3 pr-12 sm:pr-14">
              <div className="min-w-0 flex-1">
                <p className="text-xs text-ink-muted">学生答卷活页纸</p>
                <h3 className="font-hand text-xl font-bold text-ink">
                  {activeSubmission.studentName} · 《{gradingAssignment.titleZh}》
                </h3>
                <p className="mt-0.5 text-xs text-ink-muted">
                  提交时间：{formatShortMonthDayTime(activeSubmission.submittedAt)}
                  {activeSubmission.isLate ? " · 迟交" : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {typeof activeSubmission.autoObjectiveScore === "number" ? (
                  <Badge variant="secondary" className="tabular-nums">
                    客观题自动判分：{activeSubmission.autoObjectiveScore} 分
                  </Badge>
                ) : null}
                <Button type="button" size="sm" variant="ghost" onClick={() => void handleLoadVersions()}>
                  <History className="size-3.5" />
                  <span>提交版本 ({activeSubmission.versionCount ?? 1})</span>
                </Button>
              </div>
            </div>

            <Separator />

            {(() => {
              const submissionAttachmentKeys = resolveSubmissionAttachmentKeys(
                activeSubmission.attachmentKeys,
                activeSubmission.attachmentKey,
              );
              const handleSavePhotoAnnotation = async (payload: PhotoAnnotationSavePayload) => {
                if (!guardWrite("保存红笔圈画批注")) return;
                const res = await gradeSubmission(activeSubmission.id, {
                  saveAnnotationOnly: true,
                  annotatedAttachmentKey: payload.annotatedAttachmentKey ?? undefined,
                  annotationsJson: payload.annotationsJson,
                  clearAnnotation: !payload.annotatedAttachmentKey,
                });
                handleSubmissionGraded(activeSubmission.id, {
                  annotatedAttachmentKey:
                    res.submission?.annotatedAttachmentKey ?? payload.annotatedAttachmentKey,
                  annotationsJson: res.submission?.annotationsJson ?? payload.annotationsJson,
                });
              };
              const isPaperScan = activeSubmission.submissionSource === "paper_scan";

              return (
                <>
                  {submissionAttachmentKeys.length > 0 ? (
                    <PhotoAnnotationCanvas
                      submissionId={activeSubmission.id}
                      scopeId={currentUserId || "teacher"}
                      attachmentKeys={submissionAttachmentKeys}
                      annotatedAttachmentKey={activeSubmission.annotatedAttachmentKey}
                      annotationsJson={activeSubmission.annotationsJson}
                      onSaveAnnotation={handleSavePhotoAnnotation}
                    />
                  ) : null}

                  {isPaperScan && submissionAttachmentKeys.length > 0 ? (
                    <Collapsible defaultOpen={false}>
                      <CollapsibleTrigger asChild>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 gap-1 px-2 text-xs text-ink-muted"
                          data-testid="paper-scan-archive-log-toggle"
                        >
                          <ChevronDown className="size-3.5" />
                          <span>查看扫卷归档日志</span>
                        </Button>
                      </CollapsibleTrigger>
                      <CollapsibleContent className="pt-2">
                        <GradingSubmissionRichBody
                          content={activeSubmission.content}
                          subject={activeClass?.subject}
                          resetKey={`submission-${activeSubmission.id}-${activeSubmission.content ?? ""}`}
                          emptyText="（无扫卷归档日志）"
                          className="rounded-sm border border-line-soft bg-paper-soft/50 p-3 text-xs leading-6 text-ink-muted"
                          testId="grading-submission-rich-content"
                        />
                      </CollapsibleContent>
                    </Collapsible>
                  ) : (
                    <GradingSubmissionRichBody
                      content={activeSubmission.content}
                      subject={activeClass?.subject}
                      resetKey={`submission-${activeSubmission.id}-${activeSubmission.content ?? ""}`}
                      emptyText="（该生未填写文字作答，请查看客观题或附件）"
                      className="text-base leading-7 text-ink"
                      testId="grading-submission-rich-content"
                    />
                  )}
                </>
              );
            })()}

            <GradingQuizAnswersDetail
              answers={activeSubmission.quizAnswers}
              resetKeyPrefix={`submission-${activeSubmission.id}`}
            />

            <Collapsible open={versionsOpen} onOpenChange={setVersionsOpen}>
              <CollapsibleContent className="space-y-2 pt-2">
                <p className="font-hand text-xs font-bold text-ink-muted">历史提交版本快照</p>
                {versions.length === 0 ? (
                  <p className="text-xs text-ink-muted">暂无更早的历史提交快照。</p>
                ) : (
                  versions.map((v) => {
                    const isExpanded = Boolean(expandedVersionIds[v.id]);
                    return (
                      <Paper
                        key={v.id}
                        stock="slip"
                        edge="cut"
                        tilt={false}
                        seed={`ver-${v.id}`}
                        className="space-y-2.5 p-2.5 text-xs"
                      >
                        <button
                          type="button"
                          data-testid={`grading-version-toggle-${v.id}`}
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedVersionIds((prev) => ({
                              ...prev,
                              [v.id]: !prev[v.id],
                            }))
                          }
                          className="flex w-full items-center justify-between gap-2 rounded-sm text-left text-xs text-ink transition-[color,transform] hover:text-ink-you active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                        >
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="font-bold">V{v.versionNumber}</span>
                            <Badge variant="outline" className="text-xs">
                              {formatGradingVersionTriggerLabel(v.triggerEvent)}
                            </Badge>
                            <span className="text-ink-muted">
                              {formatShortMonthDayTime(v.createdAt)} ·{" "}
                              {v.score !== null ? `${v.score} 分` : "未评分"}
                            </span>
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-1 text-ink-muted">
                            <span>{isExpanded ? "收起快照" : "展开快照"}</span>
                            <ChevronDown
                              className={`size-3.5 transition-transform ${isExpanded ? "rotate-180" : ""}`}
                              aria-hidden="true"
                            />
                          </span>
                        </button>

                        {isExpanded ? (
                          <div
                            data-testid={`grading-version-snapshot-${v.id}`}
                            className="space-y-2.5 border-t border-line-soft pt-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-ink-muted">历史作答正文</span>
                              <Badge variant="outline" className="text-xs">
                                只读对照
                              </Badge>
                            </div>
                            <GradingSubmissionRichBody
                              content={v.content}
                              subject={activeClass?.subject}
                              resetKey={`version-${activeSubmission.id}-${v.id}-${v.content ?? ""}`}
                              emptyText="（该版本未填写文字作答）"
                              className="text-sm leading-6 text-ink"
                              testId={`grading-version-rich-content-${v.id}`}
                            />
                            <GradingQuizAnswersDetail
                              answers={v.answers}
                              resetKeyPrefix={`version-${activeSubmission.id}-${v.id}`}
                              title="历史客观题作答明细"
                              compactHeader
                            />
                          </div>
                        ) : null}
                      </Paper>
                    );
                  })
                )}
              </CollapsibleContent>
            </Collapsible>
          </Paper>
        )}
      </div>
    );

    const rightPane = (
      <RedPenGradingPanel
        gradingAssignment={gradingAssignment}
        activeSubmission={activeSubmission}
        activeClassId={activeClass?.id}
        currentUserId={currentUserId}
        commentTemplates={commentTemplates}
        onCommentTemplatesChange={setCommentTemplates}
        guardWrite={guardWrite}
        gradingDraftCacheRef={gradingDraftCacheRef}
        saveGradeActionRef={saveGradeActionRef}
        onReturnForRevision={handleReturnForRevision}
        onOpenReleaseDialog={handleOpenReleaseDialog}
        onSubmissionGraded={handleSubmissionGraded}
        onAllowCommentsChanged={handleAllowCommentsChanged}
        onOpenCommentLibrary={handleOpenCommentLibrary}
        commentDraftSlot={
          commentTemplateDraftOpen ? (
            <div
              data-testid="teacher-comment-template-inline-draft"
              className="space-y-2 rounded-sm border border-line bg-paper-shade/50 p-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-hand text-xs font-bold text-ink">
                  评语模板草稿（来自全局助手）
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={savingCommentDraft}
                  aria-label="收起评语草稿"
                  onClick={() => setCommentTemplateDraftOpen(false)}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Input
                  id="prefill-tpl-title"
                  value={commentTemplateDraftTitle}
                  onChange={(e) => setCommentTemplateDraftTitle(e.target.value)}
                  placeholder="模板名称（选填）"
                  className="h-8 text-xs"
                />
                <Input
                  id="prefill-tpl-category"
                  value={commentTemplateDraftCategory}
                  onChange={(e) => setCommentTemplateDraftCategory(e.target.value)}
                  placeholder="分类标签（如：鼓励肯定）"
                  className="h-8 text-xs"
                />
              </div>
              <Textarea
                id="prefill-tpl-content"
                rows={2}
                value={commentTemplateDraftContent}
                onChange={(e) => setCommentTemplateDraftContent(e.target.value)}
                placeholder="输入可复用的红笔批改评语..."
                className="text-xs"
              />
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={savingCommentDraft}
                  onClick={() => setCommentTemplateDraftOpen(false)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="xs"
                  disabled={savingCommentDraft}
                  data-testid="comment-template-draft-submit-btn"
                  onClick={async () => {
                    if (!guardWrite("保存评语模板")) return;
                    const content = commentTemplateDraftContent.trim();
                    if (!content) {
                      toast.warning("请先填写评语正文");
                      return;
                    }
                    const titlePrefix = commentTemplateDraftTitle.trim();
                    const finalContent =
                      titlePrefix && !content.startsWith(titlePrefix)
                        ? `【${titlePrefix}】${content}`
                        : content;
                    setSavingCommentDraft(true);
                    try {
                      const res = await createCommentTemplateApi({
                        category:
                          commentTemplateDraftCategory.trim() || COMMENT_CATEGORY_PRESETS[0],
                        content: finalContent,
                        isPinned: false,
                      });
                      setCommentTemplates((prev) =>
                        sortCommentTemplates([
                          res.template,
                          ...prev.filter((item) => item.id !== res.template.id),
                        ]),
                      );
                      setCommentTemplateDraftOpen(false);
                      toast.success("已保存至云端评语库");
                    } catch (err) {
                      toast.error(
                        err instanceof Error ? err.message : "保存评语模板失败，请重试",
                      );
                    } finally {
                      setSavingCommentDraft(false);
                    }
                  }}
                >
                  {savingCommentDraft ? <Loader2 className="size-3 animate-spin" /> : null}
                  <span>{savingCommentDraft ? "保存中..." : "加入评语库"}</span>
                </Button>
              </div>
            </div>
          ) : null
        }
      />
    );

    return (
      <div className="flex flex-col gap-5">
        <Paper stock="slip" edge="cut" tilt={false} seed="grading-topbar" className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            {gradingReturnTab === "gradebook" && onReturnFromGrading ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-testid="grading-return-gradebook-btn"
                onClick={() => {
                  setGradingAssignment(null);
                  onReturnFromGrading();
                }}
              >
                <ArrowLeft className="size-4" />
                <span>返回成绩册</span>
              </Button>
            ) : null}
            <Button type="button" size="sm" variant="outline" onClick={() => setGradingAssignment(null)}>
              <ArrowLeft className="size-4" />
              <span>返回作业目录</span>
            </Button>
            <div>
              <h2 className="font-hand text-lg font-bold text-ink">
                分屏红笔批改工作台 · 《{gradingAssignment.titleZh}》
              </h2>
              <p className="text-xs text-ink-muted">
                快捷键：J / K 切换答卷 · ⌘/Ctrl + Enter 保存批改
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={batchPreGrading}
              data-testid="batch-ai-pregrade-btn"
              onClick={() => void handleBatchAiPreGrade()}
            >
              <Sparkles className="size-4 text-marker" />
              <span>{batchPreGrading ? batchPreGradeProgress || "批量预批中..." : "批量 AI 预批"}</span>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="grading-more-tools-btn"
                >
                  <MoreHorizontal className="size-4" />
                  <span>更多工具</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  data-testid="assignment-question-analytics-btn"
                  onClick={() => void handleOpenQuestionAnalytics(gradingAssignment)}
                >
                  <BarChart3 className="size-4 text-ink-you" />
                  <span>逐题得分率分析</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  data-testid="open-paper-scan-archive-btn"
                  onClick={() => setPaperScanOpen(true)}
                >
                  <FileScan className="size-4 text-ink-you" />
                  <span>批量扫卷归档</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Stamp
              text={`已批 ${submissions.length - pendingCount}/${submissions.length}`}
              shape="rect"
              ink="red"
              w={92}
              h={28}
              tilt={-2}
              seed="grading-progress-stamp"
            />
          </div>
        </Paper>

        {/* 响应式条件单挂载：仅挂载桌面可拖拽分屏或移动端纵向堆叠之一，避免双倍 DOM 与重复评论请求 */}
        {isDesktopSplit ? (
          <ResizablePanelGroup orientation="horizontal" className="min-h-[540px] gap-2">
            <ResizablePanel defaultSize={58} minSize={38}>
              {leftPane}
            </ResizablePanel>
            <ResizableHandle withHandle seed="grading-split-handle" />
            <ResizablePanel defaultSize={42} minSize={32}>
              {rightPane}
            </ResizablePanel>
          </ResizablePanelGroup>
        ) : (
          <div className="flex flex-col gap-4">
            {leftPane}
            {rightPane}
          </div>
        )}

        {/* 发布成绩确认 AlertDialog */}
        <AlertDialog open={releaseDialogOpen} onOpenChange={setReleaseDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>确认公开发布本次作业成绩？</AlertDialogTitle>
              <AlertDialogDescription>
                发布后，所有已批改学生的分数与红笔评语将同步推送给学生与家长端。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>暂不发布</AlertDialogCancel>
              <AlertDialogAction onClick={() => void handleReleaseGrades()}>
                确认发布成绩
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
          {paperScanOpen ? (
            <ErrorBoundary
              scope="teacher-assignments-paper-scan"
              variant="section"
              title="纸质扫描归档弹窗加载失败"
              description="请关闭后重试打开。"
              resetKeys={[paperScanOpen, gradingAssignment.id]}
            >
              <Suspense
                fallback={<AssignmentLazyOverlayFallback label="正在按需加载纸质扫描归档工具..." />}
              >
                <LazyPaperScanArchiveDialog
                  open={paperScanOpen}
                  onOpenChange={setPaperScanOpen}
                  assignmentId={gradingAssignment.id}
                  assignmentTitle={gradingAssignment.titleZh}
                  onArchived={(_count, runBatchAiAfter) => {
                    void listAssignmentSubmissions(gradingAssignment.id).then((res) => {
                      const refreshed = res.submissions ?? [];
                      setSubmissions(refreshed);
                      if (runBatchAiAfter) {
                        void handleBatchAiPreGrade(refreshed);
                      }
                    });
                  }}
                />
              </Suspense>
            </ErrorBoundary>
          ) : null}

        {/* 单次作业逐题得分率分析与一键错题讲评主工作区二级视图 */}
        <WorkspacePageView
          open={questionAnalyticsOpen}
          onClose={() => setQuestionAnalyticsOpen(false)}
          subviewId="question-analytics"
          entityId={gradingAssignment.id}
          testId="assignment-question-analytics-sheet"
          breadcrumbLabel="逐题得分率与干扰项分析"
          title="逐题得分率与干扰项分析"
          description={`${questionAnalyticsData?.titleZh ?? gradingAssignment.titleZh} · 已统计 ${questionAnalyticsData?.totalSubmissions ?? submissions.length} 份答卷（按得分率从低到高排序）`}
          icon={<BarChart3 className="size-5 text-ink-you" />}
        >
          <Paper
            stock="paper"
            seed="assignment-question-analytics-surface"
            className="flex min-h-[60vh] flex-1 flex-col gap-4 p-5"
          >

            {onStartRemediationLesson && questionAnalyticsData && questionAnalyticsData.questions.length > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-soft/70 p-3">
                <span className="text-xs text-ink-soft">
                  一键携带低得分率错题完整题干、最高干扰项与错因直达活页备课室
                </span>
                <Button
                  type="button"
                  size="sm"
                  data-testid="analytics-remediate-all-btn"
                  onClick={() => handleStartRemediationFromAnalytics()}
                >
                  <Sparkles className="size-3.5" />
                  <span>生成补救讲评教案</span>
                </Button>
              </div>
            ) : null}

            <ScrollCueContainer
              direction="vertical"
              className="min-h-0 flex-1"
              viewportClassName="h-full pr-1 pb-4"
            >
              {loadingQuestionAnalytics ? (
                <div className="flex items-center justify-center gap-2 py-12 text-sm text-ink-muted">
                  <Loader2 className="size-4 animate-spin" />
                  <span>正在汇总全班逐题得分率与选项分布...</span>
                </div>
              ) : !questionAnalyticsData || questionAnalyticsData.questions.length === 0 ? (
                <Empty seed="question-analytics-empty">
                  <EmptyHeader>
                    <EmptyMedia doodle="light-bulb" size={56} />
                    <EmptyTitle>暂无结构化逐题分析数据</EmptyTitle>
                    <EmptyDescription>
                      该作业尚未包含结构化题目或暂无已批改答卷，完成逐题打分后即可查看得分率与干扰项分布。
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <div className="space-y-3">
                  {questionAnalyticsData.questions.map((q) => {
                    const hasDetailBreakdown =
                      (q.optionDistribution && q.optionDistribution.length > 0) ||
                      (q.subjectiveErrorSummary && q.subjectiveErrorSummary.length > 0);
                    return (
                      <Paper
                        key={q.questionId}
                        stock="paper"
                        seed={`q-analytics-${q.questionId}`}
                        className="p-4"
                        data-testid={`question-analytics-item-${q.questionId}`}
                      >
                        <div
                          className={
                            hasDetailBreakdown
                              ? "grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start"
                              : "space-y-2.5"
                          }
                        >
                          <div className={hasDetailBreakdown ? "min-w-0 space-y-2 lg:col-span-7" : "min-w-0 space-y-2"}>
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge variant="outline" className="text-xs">
                                  第 {q.index} 题
                                </Badge>
                                <Badge
                                  variant={
                                    q.scoreRate !== null && q.scoreRate < 60
                                      ? "destructive"
                                      : "secondary"
                                  }
                                  className="tabular-nums text-xs"
                                >
                                  得分率 {q.scoreRate !== null ? `${q.scoreRate.toFixed(1)}%` : "--"}
                                </Badge>
                                <span className="text-xs text-ink-muted tabular-nums">
                                  作答 {q.answeredCount}/{q.totalSubmissions} · 满分 {q.maxPoints}
                                </span>
                              </div>
                              {onStartRemediationLesson ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  data-testid={`analytics-remediate-q-${q.questionId}`}
                                  onClick={() => handleStartRemediationFromAnalytics(q)}
                                  className="h-7 shrink-0 px-2 text-xs"
                                >
                                  单题讲评备课
                                </Button>
                              ) : null}
                            </div>
                            <p className="text-xs leading-relaxed text-ink">{q.prompt}</p>
                          </div>

                          {hasDetailBreakdown ? (
                            <div className="min-w-0 space-y-2.5 border-t border-line-soft pt-2.5 lg:col-span-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-4">
                              {q.optionDistribution && q.optionDistribution.length > 0 ? (
                                <div className="space-y-1.5">
                                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs text-ink-muted">
                                    <span>选项分布</span>
                                    {q.mostConfusingDistractor ? (
                                      <Badge variant="destructive" className="text-xs">
                                        最高干扰项：{q.mostConfusingDistractor}
                                      </Badge>
                                    ) : null}
                                  </div>
                                  <div className="space-y-1">
                                    {q.optionDistribution.map((opt) => (
                                      <div
                                        key={opt.option}
                                        className="flex items-center gap-2 text-xs tabular-nums"
                                      >
                                        <span className="w-10 font-mono font-bold text-ink">
                                          {opt.option}
                                          {opt.isCorrect ? " ✓" : ""}
                                        </span>
                                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-paper-shade">
                                          <div
                                            className={`h-full ${
                                              opt.isCorrect
                                                ? "bg-green"
                                                : opt.isDistractor
                                                  ? "bg-red"
                                                  : "bg-ink-you/60"
                                            }`}
                                            style={{ width: `${Math.max(2, Math.min(100, opt.percent))}%` }}
                                          />
                                        </div>
                                        <span className="w-20 text-right text-ink-muted">
                                          {opt.count}人 ({opt.percent.toFixed(0)}%)
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              ) : null}

                              {q.subjectiveErrorSummary && q.subjectiveErrorSummary.length > 0 ? (
                                <div className="text-xs text-ink-soft">
                                  <span className="font-bold text-ink">常见错因：</span>
                                  {q.subjectiveErrorSummary.join("；")}
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </Paper>
                    );
                  })}
                </div>
              )}
            </ScrollCueContainer>
          </Paper>
        </WorkspacePageView>

        {!isSubstituteReadOnly && rubricManagerOpen ? (
          <ErrorBoundary
            scope="teacher-assignments-rubric-manager-grading"
            variant="section"
            title="量规与评语库加载失败"
            description="请关闭后重试打开。"
            resetKeys={[rubricManagerOpen, rubricManagerDefaultTab]}
          >
            <Suspense
              fallback={<AssignmentLazyOverlayFallback label="正在按需加载量规与评语库..." />}
            >
              <LazyRubricTemplateManagerSheet
                open={rubricManagerOpen}
                onOpenChange={setRubricManagerOpen}
                defaultTab={rubricManagerDefaultTab}
                currentUserId={currentUserId}
                currentUserRole={currentUserRole}
                defaultSubjectCode={activeClass?.subject || "general"}
                defaultGradeLevel={activeClass?.gradeLevel ?? null}
                refreshNonce={rubricTemplatesRefreshNonce}
                commentTemplates={commentTemplates}
                onCommentTemplatesChange={setCommentTemplates}
                guardWrite={guardWrite}
                onTemplatesMutated={() => setRubricTemplatesRefreshNonce((n) => n + 1)}
              />
            </Suspense>
          </ErrorBoundary>
        ) : null}
      </div>
    );
  }

  // ==================== 作业目录态 ====================
  return (
    <div className="flex flex-col gap-6">
      {isSubstituteReadOnly ? (
        <Paper
          stock="slip"
          edge="cut"
          tilt={false}
          seed="assignments-substitute-readonly"
          data-testid="assignments-substitute-readonly-banner"
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-ink-soft"
        >
          <div className="flex items-center gap-2">
            <Eye className="size-4 shrink-0 text-ink-you" />
            <span>
              当前为<strong>今日代课只读模式</strong>：仅展示本班已发布作业的题目与截止时间，已自动隐藏未发布草稿、标准答案、学生提交明细及红笔批改入口。
            </span>
          </div>
          <Badge variant="secondary">只读视图</Badge>
        </Paper>
      ) : (
        <div className="flex flex-wrap items-center justify-start gap-2 sm:justify-end">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="min-h-9 sm:min-h-0"
            data-testid="open-rubric-template-manager-btn"
            onClick={() => {
              setRubricManagerDefaultTab("rubrics");
              setRubricManagerOpen(true);
            }}
          >
            <Layers className="size-4" />
            <span>量规与评语库</span>
          </Button>
          <Button
            type="button"
            size="sm"
            className="min-h-9 sm:min-h-0"
            data-testid="open-assignment-create-drawer-btn"
            onClick={() => openUnifiedCreateDrawer("none")}
          >
            <Plus className="size-4" />
            <span>新建作业</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-9 sm:min-h-0"
                data-testid="assignments-more-menu-btn"
              >
                <MoreHorizontal className="size-4" />
                <span>更多</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={loadingClassWorksheet}
                data-testid="open-class-mistakes-worksheet-btn"
                onClick={() => void handleOpenClassMistakesWorksheet()}
              >
                <Printer className="size-4 text-ink-you" />
                <span>{loadingClassWorksheet ? "加载错题中..." : "打印全班讲评卷"}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                data-testid="assignments-recycle-bin-btn"
                onClick={() => setRecycleBinOpen(true)}
              >
                <Trash2 className="size-4" />
                <span>作业回收站</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {/* 高频评语模板预填草稿原位确认条（非批改态时展示在作业目录上方） */}
      {commentTemplateDraftOpen ? (
        <Paper
          stock="slip"
          edge="cut"
          tilt={false}
          seed="comment-template-inline-draft"
          data-testid="teacher-comment-template-inline-draft"
          className="space-y-3 px-4 py-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-hand text-base font-bold text-ink">评语模板草稿（原位确认）</h3>
              <p className="text-xs text-ink-muted">
                已从全局助手载入评语草稿，微调后即可直接存入云端红笔评语库。
              </p>
            </div>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={savingCommentDraft}
              aria-label="关闭评语草稿"
              onClick={() => setCommentTemplateDraftOpen(false)}
            >
              <X className="size-4" />
            </Button>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="prefill-tpl-title" className="text-xs">
                模板名称
              </Label>
              <Input
                id="prefill-tpl-title"
                value={commentTemplateDraftTitle}
                onChange={(e) => setCommentTemplateDraftTitle(e.target.value)}
                placeholder="例如：解题步骤规范表扬"
                className="h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="prefill-tpl-category" className="text-xs">
                分类标签
              </Label>
              <Input
                id="prefill-tpl-category"
                value={commentTemplateDraftCategory}
                onChange={(e) => setCommentTemplateDraftCategory(e.target.value)}
                placeholder="例如：鼓励肯定 / 错因提醒"
                className="h-8 text-xs"
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="prefill-tpl-content" className="text-xs">
              评语正文
            </Label>
            <Textarea
              id="prefill-tpl-content"
              rows={2}
              value={commentTemplateDraftContent}
              onChange={(e) => setCommentTemplateDraftContent(e.target.value)}
              placeholder="输入可复用的红笔批改评语..."
              className="text-xs"
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={savingCommentDraft}
              onClick={() => setCommentTemplateDraftOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={savingCommentDraft}
              data-testid="comment-template-draft-submit-btn"
              onClick={async () => {
                if (!guardWrite("保存评语模板")) return;
                const content = commentTemplateDraftContent.trim();
                if (!content) {
                  toast.warning("请先填写评语正文");
                  return;
                }
                const titlePrefix = commentTemplateDraftTitle.trim();
                const finalContent =
                  titlePrefix && !content.startsWith(titlePrefix)
                    ? `【${titlePrefix}】${content}`
                    : content;
                setSavingCommentDraft(true);
                try {
                  const res = await createCommentTemplateApi({
                    category: commentTemplateDraftCategory.trim() || COMMENT_CATEGORY_PRESETS[0],
                    content: finalContent,
                    isPinned: false,
                  });
                  setCommentTemplates((prev) =>
                    sortCommentTemplates([
                      res.template,
                      ...prev.filter((item) => item.id !== res.template.id),
                    ]),
                  );
                  setCommentTemplateDraftOpen(false);
                  toast.success("已保存至云端评语库");
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "保存评语模板失败，请重试");
                } finally {
                  setSavingCommentDraft(false);
                }
              }}
            >
              {savingCommentDraft ? <Loader2 className="size-3.5 animate-spin" /> : null}
              <span>{savingCommentDraft ? "保存中..." : "加入评语库"}</span>
            </Button>
          </div>
        </Paper>
      ) : null}

      <Paper stock="paper" rules="ruled" seed="assignments-dir-paper" className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-hand text-2xl font-bold text-ink">
              {isSubstituteReadOnly ? "已发布作业目录（代课只读）" : "作业目录与红笔批改入口"}
            </h2>
            <p className="text-xs text-ink-muted">
              {isSubstituteReadOnly
                ? "核对原任教师已发布的课堂作业与截止时间，点击「查看作业详情」阅览题干内容"
                : "按状态筛选班级作业，点击「红笔批改」进入 12 栏双纸页分屏批改工作台"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-line bg-paper-shade/40 p-0.5">
              <Button
                type="button"
                size="xs"
                variant={assignmentViewMode === "list" ? "default" : "ghost"}
                onClick={() => setAssignmentViewMode("list")}
                data-testid="teacher-assignments-mode-list"
              >
                <List className="size-3.5" />
                <span>列表</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant={assignmentViewMode === "calendar" ? "default" : "ghost"}
                onClick={() => setAssignmentViewMode("calendar")}
                data-testid="teacher-assignments-mode-calendar"
              >
                <CalendarDays className="size-3.5" />
                <span>日历与待办</span>
              </Button>
            </div>

            {assignmentViewMode === "list" ? (
              <div
                role="group"
                aria-label="按作业状态筛选"
                data-testid="teacher-assignments-status-filter"
                className="inline-flex flex-wrap items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/60 p-1"
              >
                {(
                  [
                    { value: "all" as const, label: `全部 (${filteredAssignments.length})` },
                    { value: "published" as const, label: "已发布" },
                    ...(!isSubstituteReadOnly ? [{ value: "draft" as const, label: "草稿" }] : []),
                    { value: "closed" as const, label: "已截止" },
                  ] as const
                ).map((item) => (
                  <Button
                    key={item.value}
                    type="button"
                    size="sm"
                    variant={statusFilter === item.value ? "default" : "ghost"}
                    aria-pressed={statusFilter === item.value}
                    onClick={() => setStatusFilter(item.value)}
                    className="h-7 px-2.5 text-xs"
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        <Separator className="my-4" />

        {loadingList ? (
          <WorkbenchSectionSkeleton rows={3} seed="teacher-skeleton-sheet" />
        ) : assignmentViewMode === "calendar" ? (
          <AssignmentDeadlineCalendar
            items={teacherCalendarItems}
            role="teacher"
            calendarTitle={activeClass ? `${activeClass.className} 作业截止日历` : "班级作业截止日历"}
            onSelectAssignment={(item) => {
              const found = assignments.find((a) => a.id === item.id);
              if (!found) return;
              if (isSubstituteReadOnly) {
                setReadOnlyPreviewAssignment(found);
              } else {
                handleOpenGradingCard(found);
              }
            }}
          />
        ) : filteredAssignments.length === 0 ? (
          <Empty seed="asg-dir-empty">
            <EmptyHeader>
              <EmptyMedia doodle="book" size={56} />
              <EmptyTitle>
                {isSubstituteReadOnly ? "当前班级暂无已发布作业" : "当前筛选下暂无作业"}
              </EmptyTitle>
              <EmptyDescription>
                {isSubstituteReadOnly
                  ? "原任教师尚未在该班发布作业，可前往课表视图查看今日教学交接包。"
                  : "点击右上角「新建作业」，在统一抽屉内自由选择手写、校本题库、AI 试卷解析或复用历史作业。"}
              </EmptyDescription>
            </EmptyHeader>
            {!isSubstituteReadOnly ? (
              <Button type="button" size="sm" onClick={() => openUnifiedCreateDrawer("none")}>
                布置第一份作业
              </Button>
            ) : null}
          </Empty>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {filteredAssignments.map((asg) => (
              <AssignmentCard
                key={asg.id}
                assignment={asg}
                readOnly={isSubstituteReadOnly}
                onViewReadOnly={setReadOnlyPreviewAssignment}
                onOpenGrading={handleOpenGradingCard}
                onRemindMissing={handleRemindMissing}
                onShareWeChat={(item) =>
                  setShareTarget({
                    resourceType: "assignment",
                    resourceId: item.id,
                    title: item.titleZh,
                    body: item.descriptionZh,
                    className: activeClass?.className,
                    subject: activeClass?.subject,
                    dueDate: item.dueAt ? item.dueAt.slice(0, 16).replace("T", " ") : undefined,
                  })
                }
                onCollectToBank={handleCollectToSchoolBank}
                defaultSubjectCode={activeClass?.subject || "general"}
                defaultGradeLevel={activeClass?.gradeLevel ?? null}
                guardWrite={guardWrite}
                onRubricTemplateSaved={() => setRubricTemplatesRefreshNonce((n) => n + 1)}
                onClone={openCloneDialogForCard}
                onEdit={openEditEditor}
                onDelete={handleRequestDeleteCard}
              />
            ))}
          </div>
        )}
      </Paper>

      {/* 代课只读作业详情弹窗（仅展示题干与截止信息，不请求提交明细且不渲染标准答案） */}
      <Dialog
        open={Boolean(readOnlyPreviewAssignment)}
        onOpenChange={(open) => !open && setReadOnlyPreviewAssignment(null)}
      >
        <DialogContent className="max-w-2xl" data-testid="assignment-substitute-readonly-dialog">
          <DialogHeader>
            <DialogTitle>{readOnlyPreviewAssignment?.titleZh}</DialogTitle>
            <DialogDescription>
              截止时间：{formatShortMonthDayTime(readOnlyPreviewAssignment?.dueAt)} · 满分{" "}
              {readOnlyPreviewAssignment?.maxScore ?? 100} 分 · 代课只读预览
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[60vh] pr-2">
            <div className="space-y-4 py-2 text-sm text-ink">
              {readOnlyPreviewAssignment?.descriptionZh ? (
                <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-3">
                  <RichMarkdownMath content={readOnlyPreviewAssignment.descriptionZh} />
                </div>
              ) : null}
              {readOnlyPreviewAssignment?.questions &&
              readOnlyPreviewAssignment.questions.length > 0 ? (
                <div className="space-y-3">
                  <p className="text-xs font-bold text-ink-muted">
                    题目清单（共 {readOnlyPreviewAssignment.questions.length} 题 · 已隐藏标准答案）
                  </p>
                  {readOnlyPreviewAssignment.questions.map((q, idx) => (
                    <div
                      key={q.id || idx}
                      className="space-y-1.5 rounded-sm border border-line-soft p-3"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-ink-muted">
                        <span>
                          第 {idx + 1} 题 · {QUESTION_TYPE_LABELS[q.type as StructuredQuestionType] ?? q.type}
                        </span>
                        <span>{q.points} 分</span>
                      </div>
                      <div className="text-sm text-ink">
                        <RichMarkdownMath content={q.prompt} />
                      </div>
                      {Array.isArray(q.options) && q.options.length > 0 ? (
                        <ul className="list-disc space-y-1 pl-5 text-xs text-ink-soft">
                          {q.options.map((opt, oIdx) => (
                            <li key={oIdx}>{opt}</li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-ink-muted">该作业未附带结构化题目清单，请参考上方作业说明。</p>
              )}
            </div>
          </ScrollArea>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setReadOnlyPreviewAssignment(null)}
            >
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 单一同屏作业发布抽屉（独立子组件隔离表单高频输入，不触发背景作业卡片重渲染） */}
      {!isSubstituteReadOnly ? (
        <AssignmentEditorDrawer
          open={editorOpen}
          onOpenChange={setEditorOpen}
          openSession={editorSession}
          classes={classes}
          activeClass={activeClass}
          selectedClassId={selectedClassId}
          currentUserId={currentUserId}
          schoolId={schoolId}
          guardWrite={guardWrite}
          onSaved={loadAssignments}
          bankRefreshNonce={bankRefreshNonce}
          rubricTemplatesRefreshNonce={rubricTemplatesRefreshNonce}
          onRubricTemplateSaved={() => setRubricTemplatesRefreshNonce((n) => n + 1)}
        />
      ) : null}

      {/* 统一二级资源库（评分量规 + 高频评语） */}
      {!isSubstituteReadOnly && rubricManagerOpen ? (
        <ErrorBoundary
          scope="teacher-assignments-rubric-manager"
          variant="section"
          title="量规与评语库加载失败"
          description="请关闭后重试打开。"
          resetKeys={[rubricManagerOpen, rubricManagerDefaultTab]}
        >
          <Suspense
            fallback={<AssignmentLazyOverlayFallback label="正在按需加载量规与评语库..." />}
          >
            <LazyRubricTemplateManagerSheet
              open={rubricManagerOpen}
              onOpenChange={setRubricManagerOpen}
              defaultTab={rubricManagerDefaultTab}
              currentUserId={currentUserId}
              currentUserRole={currentUserRole}
              defaultSubjectCode={activeClass?.subject || "general"}
              defaultGradeLevel={activeClass?.gradeLevel ?? null}
              refreshNonce={rubricTemplatesRefreshNonce}
              commentTemplates={commentTemplates}
              onCommentTemplatesChange={setCommentTemplates}
              guardWrite={guardWrite}
              onTemplatesMutated={() => setRubricTemplatesRefreshNonce((n) => n + 1)}
            />
          </Suspense>
        </ErrorBoundary>
      ) : null}

      {/* 删除作业确认 AlertDialog */}
      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认将作业移入回收站？</AlertDialogTitle>
            <AlertDialogDescription>
              作业《{deleteTarget?.titleZh}》将移入回收站，可在 30 天内随时恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleDeleteAssignment()}>确认删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 作业模块内回收站抽屉 */}
      {recycleBinOpen ? (
        <ErrorBoundary
          scope="teacher-assignments-recycle-bin"
          variant="section"
          title="作业回收站加载失败"
          description="请关闭后重试打开。"
          resetKeys={[recycleBinOpen]}
        >
          <Suspense
            fallback={<AssignmentLazyOverlayFallback label="正在按需加载作业回收站..." />}
          >
            <LazyTeacherRecycleBinSheet
              open={recycleBinOpen}
              onOpenChange={setRecycleBinOpen}
              defaultEntityType="assignment"
              title="作业回收站"
              description="恢复误删的作业活页，恢复后将立即重新出现在当前班级作业目录中。"
              onRestored={() => {
                if (activeClass?.id) {
                  void loadAssignments(activeClass.id);
                }
              }}
            />
          </Suspense>
        </ErrorBoundary>
      ) : null}

      {/* 全班高频错题 A4 讲评卷打印弹窗 */}
      {classWorksheetOpen ? (
        <ErrorBoundary
          scope="teacher-assignments-printable-worksheet"
          variant="section"
          title="讲评卷打印弹窗加载失败"
          description="请关闭后重试打开。"
          resetKeys={[classWorksheetOpen, activeClass?.id]}
        >
          <Suspense
            fallback={<AssignmentLazyOverlayFallback label="正在按需加载 A4 讲评卷打印工具..." />}
          >
            <LazyPrintableWorksheetDialog
              open={classWorksheetOpen}
              onOpenChange={setClassWorksheetOpen}
              role="teacher"
              scopeType="class_mistakes"
              defaultTitle={`${activeClass?.className || "班级"} · 高频错题讲评卷`}
              subtitle="基于班级未掌握高频错题自动生成 A4 学生作答卷与独立分页的教师参考答案/错因汇总页。"
              classId={activeClass?.id}
              className={activeClass?.className}
              items={classWorksheetItems}
            />
          </Suspense>
        </ErrorBoundary>
      ) : null}

      {/* 微信群免登录作业卡分享弹窗 */}
      {shareTarget ? (
        <ErrorBoundary
          scope="teacher-assignments-share-link"
          variant="section"
          title="分享弹窗加载失败"
          description="请关闭后重试打开。"
          resetKeys={[Boolean(shareTarget)]}
        >
          <Suspense
            fallback={<AssignmentLazyOverlayFallback label="正在按需加载分享链接弹窗..." />}
          >
            <LazyShareLinkDialog
              open={Boolean(shareTarget)}
              onOpenChange={(nextOpen) => {
                if (!nextOpen) setShareTarget(null);
              }}
              target={shareTarget}
            />
          </Suspense>
        </ErrorBoundary>
      ) : null}
    </div>
  );
}

interface AssignmentEditorDrawerProps {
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

const AssignmentEditorDrawer = memo(function AssignmentEditorDrawer({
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

  // Built-in Question Bank slot state
  const [bankQuestions, setBankQuestions] = useState<SchoolQuestionItem[]>([]);
  const [bankSearchQuery, setBankSearchQuery] = useState("");
  const [selectedBankIds, setSelectedBankIds] = useState<string[]>([]);
  const [loadingBank, setLoadingBank] = useState(false);

  // Built-in AI Exam Parse & Structured Split slot state
  const [examFile, setExamFile] = useState<File | null>(null);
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
    setLoadingBank(true);
    try {
      const res = await listSchoolQuestionsApi({ subject: activeClass?.subject });
      setBankQuestions(res.questions ?? []);
    } catch {
      setBankQuestions([]);
    } finally {
      setLoadingBank(false);
    }
  }, [activeClass?.subject]);

  useEffect(() => {
    if (bankRefreshNonce > 0 && editorOpen && drawerSlot === "bank") {
      void loadBankQuestions();
    }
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
    if (nextSlot === "bank" && bankQuestions.length === 0 && !loadingBank) {
      void loadBankQuestions();
    }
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

  const filteredBankQuestions = useMemo(() => {
    const q = bankSearchQuery.trim().toLowerCase();
    if (!q) return bankQuestions;
    return bankQuestions.filter(
      (item) =>
        item.stem.toLowerCase().includes(q) ||
        item.subject.toLowerCase().includes(q) ||
        item.questionType.toLowerCase().includes(q),
    );
  }, [bankQuestions, bankSearchQuery]);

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

  const handleFillQuestionsFromBank = () => {
    if (selectedBankIds.length === 0) return;
    const pickedItems = bankQuestions.filter((q) => selectedBankIds.includes(q.id));
    if (pickedItems.length === 0) return;
    const pickedText = pickedItems
      .map((q, i) => `${i + 1}. ${q.stem}（${q.defaultPoints}分）`)
      .join("\n");
    setFormDesc((prev) => (prev ? `${prev}\n${pickedText}` : pickedText));

    const { questions: convertedQuestions, knowledgePoints: importedKps } =
      convertSchoolQuestionsToAssignmentQuestions(
        pickedItems,
        structuredQuestions.map((q) => q.id),
      );
    if (convertedQuestions.length > 0) {
      setStructuredQuestions((prev) => [...prev, ...convertedQuestions]);
      setStructuredQuestionsExpanded(true);
    }
    if (importedKps.length > 0) {
      setDraftKnowledgePoints((prev) => mergeUniqueKnowledgePoints(prev, importedKps));
    }

    toast.success(
      `已将 ${pickedItems.length} 道结构化题目回填至作业${importedKps.length > 0 ? `（含 ${importedKps.length} 个知识点）` : ""}`,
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
                  检测到当前班级未提交的本地草稿
                  {formatDraftTimeLabel(pendingAssignmentDraft.savedAt)
                    ? `（保存于 ${formatDraftTimeLabel(pendingAssignmentDraft.savedAt)}）`
                    : ""}
                </p>
                <p className="text-xs text-ink-muted">
                  横幅未处理前已暂停自动覆盖，请先恢复草稿或忽略清除后再继续编辑。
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
                  <span>恢复草稿</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="assignment-draft-discard-btn"
                  onClick={discardAssignmentDraft}
                >
                  忽略并清除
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
              <span>仅表单编写</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={drawerSlot === "bank" ? "default" : "outline"}
              data-testid="assignment-slot-tab-bank"
              onClick={() => handleSwitchDrawerSlot("bank")}
            >
              <BookOpenCheck className="size-3.5" />
              <span>校本题库选题</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={drawerSlot === "exam" ? "default" : "outline"}
              data-testid="assignment-slot-tab-exam"
              onClick={() => handleSwitchDrawerSlot("exam")}
            >
              <FileUp className="size-3.5" />
              <span>AI 试卷解析</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={drawerSlot === "reuse" ? "default" : "outline"}
              data-testid="assignment-slot-tab-reuse"
              onClick={() => handleSwitchDrawerSlot("reuse")}
            >
              <Copy className="size-3.5" />
              <span>复用/克隆历史作业</span>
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
                <Label htmlFor="asg-title">作业标题</Label>
                <Input
                  id="asg-title"
                  data-testid="assignment-title-input"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="例如：第 22 章 二次函数顶点式分层练习"
                />
              </div>

              <div className="grid gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="asg-desc">作业要求与题目说明</Label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="assignment-ai-split-questions-btn"
                      onClick={() => setQuestionDraftNonce((n) => n + 1)}
                    >
                      <Sparkles className="size-3.5 text-marker" />
                      <span>AI 结构化拆题</span>
                    </Button>
                  </div>
                </div>

                <Textarea
                  id="asg-desc"
                  data-testid="assignment-desc-input"
                  rows={6}
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  placeholder="填写解题步骤要求、直接粘贴题干点击「AI 结构化拆题」..."
                />

                {extractSubjectToolBlocks(formDesc).length > 0 ? (
                  <div
                    className="space-y-2 pt-1"
                    data-testid="assignment-embedded-subject-tools"
                  >
                    <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                      <Wrench className="size-3.5 text-ink-you" />
                      <span>历史作业教具块（只读兼容展示）</span>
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
                  title="AI 结构化拆题草稿"
                  description="逐题微调题型、分值、题干与参考答案，确认后一键写入作业表单"
                  triggerLabel="AI 结构化拆题"
                  confirmLabel="确认写入作业"
                  loadingLabel="正在将试卷/题干拆解为结构化题目草稿..."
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

            {/* 右侧内置插槽：校本题库选题 */}
            {drawerSlot === "bank" ? (
              <Paper
                stock="slip"
                edge="cut"
                tilt={false}
                seed="assignment-inline-bank-slot"
                data-testid="assignment-slot-bank-panel"
                className="flex flex-col gap-3 p-4 lg:col-span-5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="font-hand text-base font-bold text-ink">校本题库选题</p>
                    <p className="text-xs text-ink-muted">勾选题目后直接回填左侧作业说明</p>
                  </div>
                  <Badge variant="secondary" className="tabular-nums">
                    已选 {selectedBankIds.length}
                  </Badge>
                </div>

                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
                  <Input
                    value={bankSearchQuery}
                    onChange={(e) => setBankSearchQuery(e.target.value)}
                    placeholder="搜索题干关键词..."
                    className="h-8 pl-8 text-xs"
                  />
                </div>

                <ScrollCueContainer direction="vertical" viewportClassName="max-h-72 space-y-2 pr-1">
                  {loadingBank ? (
                    <p className="py-4 text-center text-xs text-ink-muted">正在加载校本题库...</p>
                  ) : filteredBankQuestions.length === 0 ? (
                    <Empty seed="qbank-empty">
                      <EmptyHeader>
                        <EmptyMedia doodle="light-bulb" size={56} />
                        <EmptyTitle>题库暂无匹配题目</EmptyTitle>
                        <EmptyDescription>
                          可直接编写题目，或切换至「AI 试卷解析」导入试卷。
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    filteredBankQuestions.map((q) => {
                      const checked = selectedBankIds.includes(q.id);
                      return (
                        <Paper
                          key={q.id}
                          stock="paper"
                          edge="cut"
                          tilt={false}
                          seed={`qb-${q.id}`}
                          className="flex items-start justify-between gap-2.5 p-2.5"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="font-hand text-xs font-bold text-ink">{q.stem}</p>
                            <p className="mt-0.5 text-xs text-ink-muted">
                              {q.subject} · {q.questionType} · {q.defaultPoints} 分
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant={checked ? "default" : "outline"}
                            className="h-7 shrink-0 px-2 text-xs"
                            onClick={() =>
                              setSelectedBankIds((prev) =>
                                checked ? prev.filter((id) => id !== q.id) : [...prev, q.id],
                              )
                            }
                          >
                            {checked ? "已选" : "选用"}
                          </Button>
                        </Paper>
                      );
                    })
                  )}
                </ScrollCueContainer>

                <Button
                  type="button"
                  size="sm"
                  data-testid="assignment-bank-fill-btn"
                  disabled={selectedBankIds.length === 0}
                  onClick={handleFillQuestionsFromBank}
                >
                  回填至作业说明 ({selectedBankIds.length})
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
                  <Label htmlFor="asg-exam-file" className="text-xs">
                    方式一：上传试卷文件（PDF / Word / 图片）
                  </Label>
                  <Input
                    id="asg-exam-file"
                    type="file"
                    accept=".pdf,.doc,.docx,.png,.jpg,.jpeg"
                    onChange={(e) => setExamFile(e.target.files?.[0] ?? null)}
                  />
                  {examFile ? (
                    <p className="truncate text-xs text-ink-muted">已选文件：{examFile.name}</p>
                  ) : null}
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
    </>
  );
});
