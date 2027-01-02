import {
  Component,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { markErrorReportedByBoundary, reportClientError } from "@/lib/errorReporter";
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  BellRing,
  BookMarked,
  BookmarkPlus,
  CalendarClock,
  CalendarDays,
  ChevronDown,
  ClipboardCheck,
  Copy,
  Eye,
  EyeOff,
  FileScan,
  History,
  Layers,
  List,
  ListChecks,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Share2,
  Sparkles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type {
  AssignmentItem,
  AssignmentQuestionAnalyticsResponse,
  ClassStudentSummary,
  LessonPlanToAssignmentDraft,
  QuestionAnalyticsItem,
  RemediationLessonContext,
  SchoolClassSummary,
  SubmissionItem,
  SubmissionVersionItem,
  TeacherCommentTemplate,
} from "@shared/types";
import {
  batchGradeQuestionScores,
  collectQuestionsFromAssignmentApi,
  createCommentTemplateApi,
  deleteAssignment,
  fetchClassMistakesAnalyticsApi,
  getActiveProviderRequestConfig,
  getAssignmentQuestionAnalyticsApi,
  gradeSubmission,
  isOfflineQueuedError,
  listAssignmentSubmissions,
  listClassAssignments,
  listClassStudents,
  listCommentTemplatesApi,
  listSubmissionVersions,
  loadClientAISettings,
  releaseAssignmentGrades,
  requestAIGradeSuggestion,
  restoreRecycleBinItem,
  returnSubmissionForRevision,
} from "@/api";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useI18n } from "@/i18n/context";
import { isSubstituteClassRole } from "@/lib/class-role-capabilities";
import { isAbortError, runWithConcurrency } from "@/lib/concurrency";
import { buildQuestionAnalyticsRemediationContext } from "@/lib/remediation-context";
import {
  AssignmentDeadlineCalendar,
  type CalendarAssignmentItem,
} from "@/features/shared/AssignmentDeadlineCalendar";
import type { ShareLinkDialogTarget } from "@/features/share/ShareLinkDialog";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { WorkspacePageView } from "@/features/shell/WorkspaceRouteContext";
import type { PhotoAnnotationSavePayload } from "@/components/assignments/PhotoAnnotationCanvas";
import type { PrintWorksheetItemSnapshot } from "@/lib/paper-scan-worksheet-api";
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
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { RichMarkdownMath } from "@/components/ui/rich-markdown-math";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { Tally } from "@/components/ui/tally";
import { Textarea } from "@/components/ui/textarea";
import { stripSubjectToolBlocksForSpeech } from "@/features/subject-tools/block-codec";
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
import {
  COMMENT_CATEGORY_PRESETS,
  sortCommentTemplates,
} from "./rubricTemplateHelpers";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";
import type { RecycleBinFilterType } from "./TeacherRecycleBinPanel";
import {
  buildAssignmentPrefillDraftFromAgent,
  buildBlindStudentLabelMap,
  computeQuestionGradingProgress,
  filterSubmissionsByQuestion,
  findNextPendingSubmissionForQuestion,
  formatAssignmentProgressBadge,
  formatGradingVersionTriggerLabel,
  getQuestionScoreEntry,
  getStudentDisplayName,
  hasQuestionScoreForSubmission,
  normalizeQuestionOptionAnalytics,
  pickInitialGradingQuestionId,
  READONLY_QUESTION_TYPE_LABELS,
  resolveAssignmentStatusStamp,
  resolvePooledAssignmentCardSeed,
  resolvePooledAssignmentStampSeed,
  resolveSubmissionAttachmentKeysLocal,
  type AssignmentDrawerSlot,
  type AssignmentEditorSession,
  type GradingDraftSnapshot,
  type GradingViewMode,
  type QuestionQueueFilter,
} from "./teacherAssignmentHelpers";

export {
  ASSIGNMENT_CARD_SEED_POOL_SIZE,
  buildAssignmentDraftEntityId,
  buildAssignmentPrefillDraftFromAgent,
  buildCloneAssignmentPayload,
  buildCreateTargetClassIds,
  buildDefaultAssignmentDueAt,
  buildInitialQuestionScoresMap,
  buildQuestionScoresPayload,
  computeQuestionScoresTotal,
  formatAssignmentProgressBadge,
  formatDateTimeLocalInput,
  formatGradingVersionTriggerLabel,
  formatRemindMissingReceipt,
  groupRemindMissingCandidates,
  hasAnyQuestionScoreEntry,
  isAssignmentDraftDirty,
  normalizeQuestionOptionAnalytics,
  normalizeRestoredAssignmentDraft,
  resolveAssignmentPrefillFormValues,
  resolveAssignmentStatusStamp,
  resolvePooledAssignmentCardSeed,
  resolvePooledAssignmentStampSeed,
  type AssignmentTargetMode,
  type TeacherAssignmentDraftData,
} from "./teacherAssignmentHelpers";

const LazyPrintableWorksheetDialog = lazy(() =>
  import("@/features/shared/PrintableWorksheetDialog").then((m) => ({
    default: m.PrintableWorksheetDialog,
  })),
);
const LazyAssignmentExtensionsPanel = lazy(() =>
  import("./AssignmentExtensionsDialog").then((m) => ({
    default: m.AssignmentExtensionsPanel,
  })),
);

const LazyPaperScanArchiveDialog = lazy(() =>
  import("./PaperScanArchiveDialog").then((m) => ({
    default: m.PaperScanArchiveDialog,
  })),
);

const LazyRemindMissingDialog = lazy(() =>
  import("./TeacherRemindMissingDialog").then((m) => ({
    default: m.TeacherRemindMissingDialog,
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

const LazySaveRubricTemplatePopover = lazy(() =>
  import("./RubricTemplateManagerSheet").then((m) => ({
    default: m.SaveRubricTemplatePopover,
  })),
);

const LazyPhotoAnnotationCanvas = lazy(() =>
  import("@/components/assignments/PhotoAnnotationCanvas").then((m) => ({
    default: m.PhotoAnnotationCanvas,
  })),
);

const LazyRedPenGradingPanel = lazy(() =>
  import("./TeacherRedPenGradingPanel").then((m) => ({
    default: m.RedPenGradingPanel,
  })),
);

const LazyAssignmentEditorDrawer = lazy(() =>
  import("./TeacherAssignmentEditorDrawer").then((m) => ({
    default: m.AssignmentEditorDrawer,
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
  onOpenRecycleBin?: (defaultEntityType?: RecycleBinFilterType) => void;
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

type StatusFilter = "all" | "published" | "draft" | "closed";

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
  eventId?: string;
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

  static getDerivedStateFromError(error?: Error): GradingContentErrorBoundaryState {
    markErrorReportedByBoundary(error);
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    markErrorReportedByBoundary(error);
    const eventId = reportClientError({
      error,
      errorType: "ReactErrorBoundary",
      message: error?.message || "Grading content render error",
      stack: error?.stack,
      componentStack: info.componentStack ?? undefined,
      metadata: {
        scope: "grading-content",
        resetKey: this.props.resetKey,
        compact: Boolean(this.props.compact),
      },
    });
    this.setState({ eventId });
  }

  override componentDidUpdate(prevProps: GradingContentErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState(
        this.state.eventId !== undefined
          ? { hasError: false, eventId: undefined }
          : { hasError: false },
      );
    }
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, eventId: undefined });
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
              {this.state.eventId ? (
                <code
                  className="font-mono text-xs text-ink-muted"
                  data-testid="grading-content-error-event-id"
                >
                  {this.state.eventId}
                </code>
              ) : null}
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
            <span className="flex flex-wrap items-center gap-1.5 font-medium text-ink">
              <AlertTriangle className="size-3.5 shrink-0 text-red" aria-hidden="true" />
              <span>富文本或互动教具渲染异常，已自动回退为纯文本展示，不影响继续批改。</span>
              {this.state.eventId ? (
                <code
                  className="rounded-sm border border-line-soft bg-paper px-1.5 py-0.5 font-mono text-xs text-ink-muted"
                  data-testid="grading-content-error-event-id"
                >
                  {this.state.eventId}
                </code>
              ) : null}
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
  focusedQuestionId?: string | null;
}

export function GradingQuizAnswersDetail({
  answers,
  resetKeyPrefix,
  title = "客观题作答明细",
  compactHeader = false,
  focusedQuestionId = null,
}: GradingQuizAnswersDetailProps) {
  if (!answers || answers.length === 0) return null;

  return (
    <Paper
      stock="slip"
      edge="cut"
      rules="none"
      tilt={false}
      seed={`obj-answers-${resetKeyPrefix}`}
      className="space-y-2 p-3.5"
    >
      <p className={compactHeader ? "font-hand text-xs font-bold text-ink" : "font-hand text-sm font-bold text-ink"}>
        {title}
      </p>
      {answers.map((qa, i) => {
        const isFocused = Boolean(focusedQuestionId && qa.questionId === focusedQuestionId);
        return (
        <div
          key={qa.questionId}
          data-testid={`grading-quiz-answer-${qa.questionId}`}
          className={`flex items-start justify-between gap-3 rounded-sm px-2 py-1 text-xs ${
            isFocused ? "border border-red/35 bg-paper font-semibold" : ""
          }`}
        >
          <span className={`shrink-0 pt-0.5 ${isFocused ? "font-bold text-red" : "text-ink-muted"}`}>
            第 {i + 1} 题{isFocused ? "（当前聚焦）" : ""}
          </span>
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
        );
      })}
    </Paper>
  );
}

export interface AssignmentCardProps {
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

export const AssignmentCard = memo(function AssignmentCard({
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
  const { locale } = useI18n();
  const [rubricPopoverMounted, setRubricPopoverMounted] = useState(false);
  const [rubricPopoverOpen, setRubricPopoverOpen] = useState(false);

  const statusStamp = resolveAssignmentStatusStamp(asg, locale);
  const progressBadge = formatAssignmentProgressBadge(asg);

  const handleTriggerCollectRubric = () => {
    setRubricPopoverMounted(true);
    setRubricPopoverOpen(true);
  };

  return (
    <IndexCard seed={resolvePooledAssignmentCardSeed(asg.id)} rules="none" hole className="min-h-0 pt-4 pb-8">
      <IndexCardHeader className="h-auto pb-2">
        <div className="flex w-full min-w-0 items-center justify-between gap-2">
          <IndexCardTitle className="min-w-0 flex-1 truncate font-hand text-base font-bold text-ink">
            {asg.titleZh}
          </IndexCardTitle>
          <Stamp
            text={statusStamp.text}
            shape="rect"
            ink={statusStamp.ink}
            w={66}
            h={24}
            tilt={-2}
            className="shrink-0"
            data-testid={`assignment-status-stamp-${asg.id}`}
            seed={resolvePooledAssignmentStampSeed(statusStamp.seedKey)}
          />
        </div>
      </IndexCardHeader>
      <IndexCardContent className="space-y-2 text-xs text-ink-soft">
        <p className="line-clamp-2">
          {stripSubjectToolBlocksForSpeech(asg.descriptionZh) || "暂无作业说明"}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline" disableInk>
            截止 {formatShortMonthDayTime(asg.dueAt)}
          </Badge>
          <Badge variant="secondary" className="tabular-nums" disableInk>
            满分 {asg.maxScore ?? 100}
          </Badge>
          {progressBadge ? (
            <Badge
              variant="outline"
              disableInk
              data-testid={`assignment-progress-badge-${asg.id}`}
              className={
                progressBadge.pendingCount > 0
                  ? "border-red/45 text-red tabular-nums"
                  : "tabular-nums"
              }
            >
              {progressBadge.text}
            </Badge>
          ) : null}
          {asg.isScheduled ? (
            <Badge variant="outline" disableInk>
              定时发布
            </Badge>
          ) : null}
          {asg.targetGroupIds && asg.targetGroupIds.length > 0 ? (
            <Badge variant="secondary" disableInk>
              分层布置
            </Badge>
          ) : null}
        </div>
      </IndexCardContent>
      <IndexCardFooter className="flex flex-wrap items-center justify-between gap-1.5 pt-2">
        {readOnly ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disableInk
            data-testid={`assignment-readonly-view-btn-${asg.id}`}
            onClick={() => onViewReadOnly?.(asg)}
          >
            <Eye className="size-3.5" />
            <span>查看作业详情</span>
          </Button>
        ) : (
          <>
            <Button type="button" size="sm" disableInk onClick={() => onOpenGrading(asg)}>
              <ClipboardCheck className="size-3.5" />
              <span>红笔批改</span>
            </Button>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disableInk
                onClick={() => onRemindMissing(asg)}
                aria-label="一键催交"
              >
                <BellRing className="size-3.5" />
                <span>一键催交</span>
              </Button>
              {guardWrite && asg.rubric && asg.rubric.length > 0 ? (
                rubricPopoverMounted ? (
                  <ErrorBoundary
                    scope={`assignment-collect-rubric-${asg.id}`}
                    variant="section"
                    title="收藏量规弹窗加载失败"
                    description="请重试点击。"
                    resetKeys={[rubricPopoverOpen]}
                  >
                    <Suspense
                      fallback={
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disableInk
                          disabled
                          data-testid={`assignment-collect-rubric-btn-${asg.id}`}
                          data-rubric-popover-loading="true"
                          aria-label="正在加载收藏量规弹窗"
                          title="正在加载收藏量规弹窗..."
                        >
                          <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
                        </Button>
                      }
                    >
                      <LazySaveRubricTemplatePopover
                        mode="from-assignment"
                        sourceAssignment={asg}
                        defaultSubjectCode={defaultSubjectCode}
                        defaultGradeLevel={defaultGradeLevel}
                        guardWrite={guardWrite}
                        open={rubricPopoverOpen}
                        onOpenChange={setRubricPopoverOpen}
                        onSaved={() => onRubricTemplateSaved?.()}
                        trigger={
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disableInk
                            data-testid={`assignment-collect-rubric-btn-${asg.id}`}
                            aria-label="收藏量规为模板"
                            title="收藏量规为模板"
                          >
                            <BookmarkPlus className="size-3.5" />
                          </Button>
                        }
                      />
                    </Suspense>
                  </ErrorBoundary>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disableInk
                    data-testid={`assignment-collect-rubric-btn-${asg.id}`}
                    aria-label="收藏量规为模板"
                    title="收藏量规为模板"
                    onClick={handleTriggerCollectRubric}
                  >
                    <BookmarkPlus className="size-3.5" />
                  </Button>
                )
              ) : null}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disableInk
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

export function TeacherAssignmentsView({
  classes,
  initialAssignments,
  selectedClassId,
  currentUserId,
  currentUserRole,
  schoolId,
  onRefreshWorkspace,
  onOpenRecycleBin,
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

  // Delete Assignment AlertDialog
  const [deleteTarget, setDeleteTarget] = useState<AssignmentItem | null>(null);
  const [remindTarget, setRemindTarget] = useState<AssignmentItem | null>(null);

  // Split-Screen Red-Pen Grading State (high-frequency inputs isolated in RedPenGradingPanel)
  const [gradingAssignment, setGradingAssignment] = useState<AssignmentItem | null>(null);
  const [detailWorkspaceTab, setDetailWorkspaceTab] = useState<"grading" | "extensions">("grading");
  const [classStudentsForExt, setClassStudentsForExt] = useState<ClassStudentSummary[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionItem[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [subFilter, setSubFilter] = useState<"all" | "pending" | "graded">("all");
  const [activeSubId, setActiveSubId] = useState<string | null>(null);
  const [gradingMode, setGradingMode] = useState<GradingViewMode>("by_student");
  const [blindMode, setBlindMode] = useState(false);
  const [activeQuestionId, setActiveQuestionId] = useState<string | null>(null);
  const [questionSubFilter, setQuestionSubFilter] = useState<QuestionQueueFilter>("all");
  const saveQuestionGradeActionRef = useRef<(() => Promise<void>) | null>(null);
  const questionScoreInputRef = useRef<HTMLInputElement | null>(null);
  const seedQuestionScoreDigitRef = useRef<((digit: string) => void) | null>(null);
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
      setGradingMode("by_student");
      setBlindMode(false);
      setQuestionSubFilter("all");
      setActiveQuestionId(pickInitialGradingQuestionId(asg.questions));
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

  const assignmentQuestions = useMemo(
    () => gradingAssignment?.questions ?? [],
    [gradingAssignment?.questions],
  );
  const hasStructuredQuestions = assignmentQuestions.length > 0;
  const effectiveGradingMode: GradingViewMode =
    gradingMode === "by_question" && hasStructuredQuestions ? "by_question" : "by_student";

  const activeQuestionIndex = useMemo(() => {
    if (!hasStructuredQuestions) return -1;
    const idx = activeQuestionId
      ? assignmentQuestions.findIndex((q) => q.id === activeQuestionId)
      : -1;
    return idx >= 0 ? idx : 0;
  }, [activeQuestionId, assignmentQuestions, hasStructuredQuestions]);

  const activeQuestion = useMemo(
    () => (activeQuestionIndex >= 0 ? assignmentQuestions[activeQuestionIndex] ?? null : null),
    [activeQuestionIndex, assignmentQuestions],
  );

  useEffect(() => {
    setDetailWorkspaceTab("grading");
  }, [gradingAssignment?.id]);

  useEffect(() => {
    if (detailWorkspaceTab !== "extensions" || !activeClass?.id) return;
    let cancelled = false;
    void listClassStudents(activeClass.id)
      .then((res) => {
        if (!cancelled) {
          setClassStudentsForExt(res.students ?? []);
        }
      })
      .catch(() => {
        // Fallback to submission roster if class student list fails
      });
    return () => {
      cancelled = true;
    };
  }, [detailWorkspaceTab, activeClass?.id]);

  const extensionRosterStudents = useMemo(() => {
    const subByStudent = new Map<string, SubmissionItem>();
    for (const sub of submissions) {
      subByStudent.set(sub.studentUserId, sub);
    }
    const merged = new Map<
      string,
      {
        studentId: string;
        studentNo?: string;
        displayName: string;
        displayNameEn?: string;
        submissionStatus?: string;
        isLate?: boolean;
        latePenaltyApplied?: number;
        score?: number | null;
      }
    >();
    for (const st of classStudentsForExt) {
      const sub = subByStudent.get(st.studentId);
      merged.set(st.studentId, {
        studentId: st.studentId,
        studentNo: st.studentNo,
        displayName: st.displayName,
        displayNameEn: st.displayNameEn,
        submissionStatus: sub?.status ?? "pending",
        isLate: sub?.isLate,
        latePenaltyApplied: sub?.latePenaltyApplied,
        score: sub?.score ?? null,
      });
    }
    for (const sub of submissions) {
      if (!merged.has(sub.studentUserId)) {
        merged.set(sub.studentUserId, {
          studentId: sub.studentUserId,
          displayName: sub.studentName || sub.studentUserId,
          displayNameEn: sub.studentNameEn,
          submissionStatus: sub.status,
          isLate: sub.isLate,
          latePenaltyApplied: sub.latePenaltyApplied,
          score: sub.score ?? null,
        });
      }
    }
    return Array.from(merged.values());
  }, [classStudentsForExt, submissions]);

  const blindLabelMap = useMemo(() => buildBlindStudentLabelMap(submissions), [submissions]);

  const questionProgressMap = useMemo(
    () => computeQuestionGradingProgress(submissions, assignmentQuestions),
    [submissions, assignmentQuestions],
  );

  const filteredSubmissions = useMemo(() => {
    if (subFilter === "pending") return submissions.filter((s) => s.status !== "graded");
    if (subFilter === "graded") return submissions.filter((s) => s.status === "graded");
    return submissions;
  }, [submissions, subFilter]);

  const questionFilteredSubmissions = useMemo(
    () => filterSubmissionsByQuestion(submissions, activeQuestion?.id ?? null, questionSubFilter),
    [submissions, activeQuestion?.id, questionSubFilter],
  );

  const activeQueueSubmissions =
    effectiveGradingMode === "by_question" ? questionFilteredSubmissions : filteredSubmissions;

  const activeSubmission = useMemo(
    () => submissions.find((s) => s.id === activeSubId) ?? activeQueueSubmissions[0] ?? null,
    [submissions, activeSubId, activeQueueSubmissions],
  );

  const activeSubmissionDisplayName = useMemo(
    () => getStudentDisplayName(activeSubmission, blindMode, blindLabelMap),
    [activeSubmission, blindMode, blindLabelMap],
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
            studentName: activeSubmissionDisplayName,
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
    activeSubmissionDisplayName,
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

  const handleSwitchQuestion = useCallback(
    (delta: number) => {
      if (!hasStructuredQuestions || assignmentQuestions.length === 0) return;
      const nextIdx =
        (activeQuestionIndex + delta + assignmentQuestions.length) % assignmentQuestions.length;
      const nextQ = assignmentQuestions[nextIdx];
      if (nextQ) {
        setActiveQuestionId(nextQ.id);
      }
    },
    [activeQuestionIndex, assignmentQuestions, hasStructuredQuestions],
  );

  const handleSwitchStudent = useCallback(
    (delta: number) => {
      if (activeQueueSubmissions.length === 0) return;
      const idx = activeQueueSubmissions.findIndex((s) => s.id === activeSubmission?.id);
      const baseIdx = idx >= 0 ? idx : 0;
      const next =
        activeQueueSubmissions[
          (baseIdx + delta + activeQueueSubmissions.length) % activeQueueSubmissions.length
        ];
      if (next) selectSubmission(next);
    },
    [activeQueueSubmissions, activeSubmission?.id, selectSubmission],
  );

  const handleSaveQuestionGrade = useCallback(
    async (payload: {
      submissionId: string;
      questionId: string;
      score: number;
      comment: string;
    }): Promise<boolean> => {
      if (!gradingAssignment) return false;
      if (!guardWrite("按题号保存单题批改分数")) return false;
      const targetSub = submissions.find((s) => s.id === payload.submissionId) ?? null;
      const studentLabel = getStudentDisplayName(targetSub, blindMode, blindLabelMap) || "当前学生";
      try {
        const res = await batchGradeQuestionScores(
          gradingAssignment.id,
          payload.questionId,
          {
            items: [
              {
                submissionId: payload.submissionId,
                score: payload.score,
                comment: payload.comment,
              },
            ],
          },
          { offlineLabel: `按题批改「${studentLabel}」（${payload.score} 分）` },
        );
        const updated = res.submissions?.find((item) => item.id === payload.submissionId);
        let nextSubmissionsSnapshot = submissions;
        if (updated) {
          nextSubmissionsSnapshot = submissions.map((s) =>
            s.id === payload.submissionId
              ? {
                  ...s,
                  score: updated.score,
                  status: updated.status,
                  gradedAt: updated.gradedAt ?? s.gradedAt,
                  gradeReleaseStatus: updated.gradeReleaseStatus ?? s.gradeReleaseStatus,
                  questionScores: updated.questionScores,
                }
              : s,
          );
          setSubmissions(nextSubmissionsSnapshot);
        }

        const nextPending = findNextPendingSubmissionForQuestion(
          nextSubmissionsSnapshot,
          payload.questionId,
          payload.submissionId,
        );
        if (nextPending) {
          selectSubmission(nextPending);
          toast.success(`已保存「${studentLabel}」第 ${activeQuestionIndex + 1} 题：${payload.score} 分，已切至下一位`);
        } else {
          toast.success(`已保存「${studentLabel}」第 ${activeQuestionIndex + 1} 题：${payload.score} 分（本题全部已批）`);
        }
        requestAnimationFrame(() => {
          questionScoreInputRef.current?.focus();
          questionScoreInputRef.current?.select();
        });
        return true;
      } catch (err) {
        if (isOfflineQueuedError(err)) {
          toast.info(err.message);
          return true;
        }
        toast.error(err instanceof Error ? err.message : "保存单题分数失败");
        return false;
      }
    },
    [
      activeQuestionIndex,
      blindLabelMap,
      blindMode,
      gradingAssignment,
      guardWrite,
      selectSubmission,
      submissions,
    ],
  );

  // Keyboard shortcuts:
  // - By student: J / K switch submissions, Cmd/Ctrl+Enter save grade
  // - By question: 0-9 quick score focus, Enter save & advance, J / K switch student, [ / ] or ArrowLeft / ArrowRight switch question
  useEffect(() => {
    if (!gradingAssignment) return;
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const isEditable =
        tag === "input" || tag === "textarea" || Boolean(target?.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        if (effectiveGradingMode === "by_question") {
          void saveQuestionGradeActionRef.current?.();
        } else {
          void saveGradeActionRef.current?.();
        }
        return;
      }

      if (isEditable) return;

      if (effectiveGradingMode === "by_question") {
        if (!e.metaKey && !e.ctrlKey && !e.altKey && /^[0-9]$/.test(e.key)) {
          e.preventDefault();
          seedQuestionScoreDigitRef.current?.(e.key);
          return;
        }
        if (e.key === "[" || e.key === "ArrowLeft") {
          e.preventDefault();
          handleSwitchQuestion(-1);
          return;
        }
        if (e.key === "]" || e.key === "ArrowRight") {
          e.preventDefault();
          handleSwitchQuestion(1);
          return;
        }
      }

      if (activeQueueSubmissions.length === 0) return;
      if (e.key.toLowerCase() === "j") {
        handleSwitchStudent(1);
      } else if (e.key.toLowerCase() === "k") {
        handleSwitchStudent(-1);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeQueueSubmissions.length,
    effectiveGradingMode,
    gradingAssignment,
    handleSwitchQuestion,
    handleSwitchStudent,
  ]);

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
    (asg: AssignmentItem) => {
      if (!guardWrite("一键催交未交作业")) return;
      setRemindTarget(asg);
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
    const deletedId = deleteTarget.id;
    const deletedTitle = deleteTarget.titleZh;
    const targetClassId = activeClass.id;
    try {
      await deleteAssignment(deletedId);
      setDeleteTarget(null);
      await loadAssignments(targetClassId);
      toast.success(
        deletedTitle ? `已将作业「${deletedTitle}」移入回收站` : "已将作业移入回收站",
        {
          duration: 5000,
          action: {
            label: "撤销",
            onClick: () => {
              void restoreRecycleBinItem("assignment", deletedId)
                .then(async () => {
                  toast.success("已撤销删除并恢复作业");
                  await loadAssignments(targetClassId);
                  onRefreshWorkspace?.();
                })
                .catch((err) => {
                  toast.error(err instanceof Error ? err.message : "撤销恢复失败");
                });
            },
          },
        },
      );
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
    const activeQuestionStats = activeQuestion
      ? questionProgressMap[activeQuestion.id] ?? { graded: 0, total: submissions.length }
      : { graded: 0, total: submissions.length };
    const activeQuestionPendingCount = Math.max(
      0,
      activeQuestionStats.total - activeQuestionStats.graded,
    );

    const leftPane = (
      <div className="flex h-full flex-col gap-4 pr-1">
        {/* 按题号模式：题号导航条（无横线语义纸面 + 隐藏滚动条） */}
        {effectiveGradingMode === "by_question" && hasStructuredQuestions ? (
          <Paper
            stock="slip"
            edge="cut"
            rules="none"
            tilt={false}
            seed="grading-question-nav"
            data-testid="grading-question-nav"
            className="space-y-2 p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-hand text-sm font-bold text-ink">
                题号导航（共 {assignmentQuestions.length} 题）
              </span>
              <span className="text-xs text-ink-muted">
                点击题号或按 [ / ] 切换，全班同题连批
              </span>
            </div>
            <ScrollCueContainer
              direction="horizontal"
              viewportClassName="flex items-center gap-2 pb-0.5"
            >
              {assignmentQuestions.map((q, qIdx) => {
                const isActiveQ = q.id === activeQuestion?.id;
                const qMax = Number(q.points) > 0 ? Number(q.points) : 10;
                const prog = questionProgressMap[q.id] ?? { graded: 0, total: submissions.length };
                const isAllDone = prog.total > 0 && prog.graded >= prog.total;
                return (
                  <Button
                    key={q.id}
                    type="button"
                    size="sm"
                    variant={isActiveQ ? "default" : "outline"}
                    data-testid={`grading-question-nav-btn-${q.id}`}
                    aria-pressed={isActiveQ}
                    onClick={() => setActiveQuestionId(q.id)}
                    className="h-8 shrink-0 gap-1.5 px-2.5 text-xs"
                  >
                    <span className="font-bold">第 {qIdx + 1} 题</span>
                    <span className="tabular-nums opacity-80">{qMax}分</span>
                    <Badge
                      variant={isActiveQ ? "outline" : isAllDone ? "secondary" : "outline"}
                      disableInk
                      className={
                        isActiveQ
                          ? "border-ink/35 bg-paper px-1.5 py-0 text-xs font-semibold text-ink tabular-nums"
                          : "px-1.5 py-0 text-xs tabular-nums"
                      }
                    >
                      {prog.graded}/{prog.total}
                    </Badge>
                  </Button>
                );
              })}
            </ScrollCueContainer>
          </Paper>
        ) : null}

        {/* 提交队列条 */}
        <Paper stock="slip" edge="cut" rules="none" tilt={false} seed="grading-queue-strip" className="p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-hand text-sm font-bold text-ink">
                {effectiveGradingMode === "by_question" && activeQuestion
                  ? `第 ${activeQuestionIndex + 1} 题提交队列 (${submissions.length})`
                  : `学生提交队列 (${submissions.length})`}
              </span>
              <Tally
                count={Math.min(
                  effectiveGradingMode === "by_question" ? activeQuestionPendingCount : pendingCount,
                  20,
                )}
                size="sm"
                tone="red"
                seed="grading-pending-tally"
              />
            </div>
            {effectiveGradingMode === "by_question" ? (
              <div
                role="group"
                aria-label="按本题批改状态筛选提交"
                data-testid="teacher-grading-question-filter"
                className="inline-flex flex-wrap items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/60 p-0.5"
              >
                {(
                  [
                    { value: "all" as const, label: "全部" },
                    { value: "pending" as const, label: `本题待批(${activeQuestionPendingCount})` },
                    { value: "graded" as const, label: `本题已批(${activeQuestionStats.graded})` },
                  ] as const
                ).map((item) => (
                  <Button
                    key={item.value}
                    type="button"
                    size="sm"
                    variant={questionSubFilter === item.value ? "default" : "ghost"}
                    aria-pressed={questionSubFilter === item.value}
                    onClick={() => setQuestionSubFilter(item.value)}
                    className="h-7 px-2.5 text-xs"
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            ) : (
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
            )}
          </div>

          <ScrollArea className="mt-3 max-h-36">
            <div className="flex flex-wrap gap-2 pb-1">
              {activeQueueSubmissions.map((sub) => {
                const isSelected = sub.id === activeSubmission?.id;
                const displayName = getStudentDisplayName(sub, blindMode, blindLabelMap);
                const qEntry =
                  effectiveGradingMode === "by_question"
                    ? getQuestionScoreEntry(sub, activeQuestion?.id)
                    : null;
                const isGradedInMode =
                  effectiveGradingMode === "by_question"
                    ? qEntry !== null
                    : sub.status === "graded";
                const scoreText =
                  effectiveGradingMode === "by_question"
                    ? qEntry !== null
                      ? `${qEntry.score}分`
                      : "本题待批"
                    : sub.status === "graded"
                      ? `${sub.score}分`
                      : "待批";
                return (
                  <Button
                    key={sub.id}
                    type="button"
                    size="sm"
                    variant={isSelected ? "default" : "outline"}
                    onClick={() => selectSubmission(sub)}
                    className="gap-1.5"
                  >
                    <span>{displayName}</span>
                    {sub.submissionSource === "paper_scan" ? (
                      <Badge
                        variant="outline"
                        disableInk
                        className={
                          isSelected
                            ? "border-ink/35 bg-paper text-xs font-semibold text-ink"
                            : "text-xs"
                        }
                      >
                        纸质扫卷
                      </Badge>
                    ) : null}
                    {isGradedInMode ? (
                      <Badge
                        variant={isSelected ? "outline" : "secondary"}
                        disableInk
                        data-testid={`grading-queue-score-badge-${sub.id}`}
                        className={
                          isSelected
                            ? "border-ink/35 bg-paper font-semibold tabular-nums text-xs text-ink"
                            : "tabular-nums text-xs"
                        }
                      >
                        {scoreText}
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        disableInk
                        data-testid={`grading-queue-status-badge-${sub.id}`}
                        className={
                          isSelected
                            ? "border-ink/35 bg-paper font-semibold text-xs text-ink"
                            : "text-xs"
                        }
                      >
                        {scoreText}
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
            rules="none"
            fastener="clip"
            seed={`student-paper-${activeSubmission.id}`}
            className="flex-1 space-y-4 p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3 pr-12 sm:pr-14">
              <div className="min-w-0 flex-1">
                <p className="text-xs text-ink-muted">
                  {blindMode ? "匿名盲评答卷活页纸" : "学生答卷活页纸"}
                </p>
                <h3
                  data-testid="grading-paper-student-heading"
                  className="font-hand text-xl font-bold text-ink"
                >
                  {activeSubmissionDisplayName} · 《{gradingAssignment.titleZh}》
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

            {/* 按题号模式：单题题干、参考答案与该生本题作答聚焦对照卡片 */}
            {effectiveGradingMode === "by_question" && activeQuestion ? (
              (() => {
                const qMax = Number(activeQuestion.points) > 0 ? Number(activeQuestion.points) : 10;
                const matchedQuizAns = (activeSubmission.quizAnswers ?? []).find(
                  (qa) => qa.questionId === activeQuestion.id,
                );
                const qTypeLabel =
                  READONLY_QUESTION_TYPE_LABELS[activeQuestion.type] ?? "主观/解答题";
                return (
                  <Paper
                    stock="slip"
                    edge="cut"
                    rules="none"
                    tilt={false}
                    seed={`focused-q-${activeQuestion.id}`}
                    data-testid="grading-focused-question-card"
                    className="space-y-3 border border-red/25 p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-hand text-base font-bold text-red">
                          当前聚焦：第 {activeQuestionIndex + 1} 题
                        </span>
                        <Badge variant="outline" className="text-xs">
                          {qTypeLabel}
                        </Badge>
                        <Badge variant="secondary" className="text-xs tabular-nums">
                          满分 {qMax} 分
                        </Badge>
                      </div>
                      {hasQuestionScoreForSubmission(activeSubmission, activeQuestion.id) ? (
                        <Badge variant="secondary" className="text-xs tabular-nums">
                          本题已评 {getQuestionScoreEntry(activeSubmission, activeQuestion.id)?.score} 分
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-xs">
                          本题待批
                        </Badge>
                      )}
                    </div>

                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-ink-muted">题干</p>
                      <GradingContentErrorBoundary
                        resetKey={`focused-stem-${activeQuestion.id}`}
                        fallbackText={activeQuestion.prompt}
                        compact
                      >
                        <RichMarkdownMath
                          content={activeQuestion.prompt}
                          compact
                          className="text-sm leading-6 text-ink"
                        />
                      </GradingContentErrorBoundary>
                    </div>

                    {activeQuestion.answerKey?.trim() ? (
                      <div className="rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2">
                        <p className="text-xs font-semibold text-ink-muted">参考答案</p>
                        <GradingContentErrorBoundary
                          resetKey={`focused-key-${activeQuestion.id}`}
                          fallbackText={activeQuestion.answerKey}
                          compact
                        >
                          <RichMarkdownMath
                            content={activeQuestion.answerKey}
                            compact
                            className="mt-1 text-xs leading-5 text-ink"
                          />
                        </GradingContentErrorBoundary>
                      </div>
                    ) : null}

                    <div className="rounded-sm border border-line bg-paper px-3 py-2.5">
                      <p className="text-xs font-semibold text-ink-muted">
                        {activeSubmissionDisplayName} 的本题作答
                      </p>
                      {matchedQuizAns?.answer?.trim() ? (
                        <GradingContentErrorBoundary
                          resetKey={`focused-ans-${activeSubmission.id}-${activeQuestion.id}-${matchedQuizAns.answer}`}
                          fallbackText={matchedQuizAns.answer}
                          compact
                        >
                          <RichMarkdownMath
                            content={matchedQuizAns.answer}
                            compact
                            className="mt-1 text-sm leading-6 text-ink"
                          />
                        </GradingContentErrorBoundary>
                      ) : (
                        <p className="mt-1 text-xs text-ink-muted">
                          未匹配到独立结构化小题作答，请直接查看下方整卷文字或手写扫卷图片。
                        </p>
                      )}
                    </div>
                  </Paper>
                );
              })()
            ) : null}

            {(() => {
              const submissionAttachmentKeys = resolveSubmissionAttachmentKeysLocal(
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
                    <>
                      {effectiveGradingMode === "by_question" && activeQuestion ? (
                        <div
                          data-testid="grading-photo-question-hint"
                          className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-red/25 bg-paper-shade/60 px-3 py-2 text-xs text-ink"
                        >
                          <span className="font-semibold text-red">
                            当前正在批改：第 {activeQuestionIndex + 1} 题（满分{" "}
                            {Number(activeQuestion.points) > 0 ? Number(activeQuestion.points) : 10} 分）
                          </span>
                          <span className="text-ink-muted">
                            扫卷/拍照提交保留站内红笔批注画布，可直接在下方圈画并录入本题分值
                          </span>
                        </div>
                      ) : null}
                      <ErrorBoundary
                        scope="teacher-assignments-photo-annotation"
                        variant="section"
                        title="图片批注画布加载失败"
                        description="请刷新或重新打开当前提交重试。"
                        resetKeys={[activeSubmission.id]}
                      >
                        <Suspense
                          fallback={<AssignmentLazyOverlayFallback label="正在按需加载图片批注画布..." />}
                        >
                          <LazyPhotoAnnotationCanvas
                            submissionId={activeSubmission.id}
                            scopeId={currentUserId || "teacher"}
                            attachmentKeys={submissionAttachmentKeys}
                            annotatedAttachmentKey={activeSubmission.annotatedAttachmentKey}
                            annotationsJson={activeSubmission.annotationsJson}
                            onSaveAnnotation={handleSavePhotoAnnotation}
                          />
                        </Suspense>
                      </ErrorBoundary>
                    </>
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
              focusedQuestionId={effectiveGradingMode === "by_question" ? activeQuestion?.id ?? null : null}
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
      <ErrorBoundary
        scope="teacher-assignments-redpen-grading"
        variant="section"
        title="红笔批改面板加载失败"
        description="请重新选择学生或刷新页面后重试。"
        resetKeys={[gradingAssignment.id, activeSubmission?.id]}
      >
        <Suspense
          fallback={<AssignmentLazyOverlayFallback label="正在按需加载红笔批改工作台..." />}
        >
      <LazyRedPenGradingPanel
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
        gradingMode={effectiveGradingMode}
        blindMode={blindMode}
        displayStudentName={activeSubmissionDisplayName}
        activeQuestion={activeQuestion}
        activeQuestionIndex={Math.max(0, activeQuestionIndex)}
        questionProgress={activeQuestionStats}
        onSaveQuestionGrade={handleSaveQuestionGrade}
        saveQuestionGradeActionRef={saveQuestionGradeActionRef}
        questionScoreInputRef={questionScoreInputRef}
        seedQuestionScoreDigitRef={seedQuestionScoreDigitRef}
        onPrevQuestion={hasStructuredQuestions ? () => handleSwitchQuestion(-1) : undefined}
        onNextQuestion={hasStructuredQuestions ? () => handleSwitchQuestion(1) : undefined}
        onPrevStudent={activeQueueSubmissions.length > 1 ? () => handleSwitchStudent(-1) : undefined}
        onNextStudent={activeQueueSubmissions.length > 1 ? () => handleSwitchStudent(1) : undefined}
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
        </Suspense>
      </ErrorBoundary>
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
                {effectiveGradingMode === "by_question"
                  ? "快捷键：0-9 快速录分 · Enter 保存并切下一位 · J / K 切学生 · [ / ] 或 ← / → 切题号"
                  : "快捷键：J / K 切换答卷 · ⌘/Ctrl + Enter 保存批改"}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* 双视角切换：按学生 / 按题号 */}
            <div
              role="group"
              aria-label="批改视角切换"
              data-testid="grading-mode-toggle"
              className="inline-flex items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/60 p-0.5"
            >
              <Button
                type="button"
                size="sm"
                variant={effectiveGradingMode === "by_student" ? "default" : "ghost"}
                aria-pressed={effectiveGradingMode === "by_student"}
                data-testid="grading-mode-by-student"
                onClick={() => setGradingMode("by_student")}
                className="h-7 gap-1 px-2.5 text-xs"
              >
                <Users className="size-3.5" />
                <span>按学生</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant={effectiveGradingMode === "by_question" ? "default" : "ghost"}
                aria-pressed={effectiveGradingMode === "by_question"}
                disabled={!hasStructuredQuestions}
                title={
                  hasStructuredQuestions
                    ? "按题号跨学生连续批改"
                    : "纯开放式作业未配置结构化题目列表，不支持按题号模式"
                }
                data-testid="grading-mode-by-question"
                onClick={() => {
                  if (!hasStructuredQuestions) return;
                  if (!activeQuestionId) {
                    setActiveQuestionId(pickInitialGradingQuestionId(assignmentQuestions));
                  }
                  setGradingMode("by_question");
                }}
                className="h-7 gap-1 px-2.5 text-xs"
              >
                <ListChecks className="size-3.5" />
                <span>按题号</span>
              </Button>
            </div>

            <Button
              type="button"
              size="sm"
              variant={detailWorkspaceTab === "extensions" ? "default" : "outline"}
              aria-pressed={detailWorkspaceTab === "extensions"}
              data-testid="assignment-extensions-tab-btn"
              onClick={() =>
                setDetailWorkspaceTab((prev) => (prev === "extensions" ? "grading" : "extensions"))
              }
              className="h-8 gap-1.5 text-xs"
            >
              <CalendarClock className="size-3.5" />
              <span>{detailWorkspaceTab === "extensions" ? "返回红笔批改" : "个性化延期"}</span>
            </Button>

            {/* 匿名盲评开关 */}
            <Button
              type="button"
              size="sm"
              variant={blindMode ? "default" : "outline"}
              aria-pressed={blindMode}
              data-testid="grading-blind-mode-toggle"
              onClick={() => setBlindMode((prev) => !prev)}
              className="h-8 gap-1.5 text-xs"
            >
              {blindMode ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              <span>{blindMode ? "匿名盲评：已开启" : "匿名盲评"}</span>
            </Button>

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

        {/* 主工作区：个性化延期管理视图 或 响应式条件单挂载红笔批改分屏 */}
        {detailWorkspaceTab === "extensions" ? (
          <ErrorBoundary
            scope={`teacher-assignment-extensions-${gradingAssignment.id}`}
            variant="section"
            title="个性化延期工作区加载失败"
            description="请点击重试或切换回红笔批改。"
            resetKeys={[gradingAssignment.id, detailWorkspaceTab]}
          >
            <Suspense
              fallback={<AssignmentLazyOverlayFallback label="正在加载个性化延期管理工作区..." />}
            >
              <LazyAssignmentExtensionsPanel
                assignment={{
                  id: gradingAssignment.id,
                  titleZh: gradingAssignment.titleZh,
                  titleEn: gradingAssignment.titleEn,
                  dueAt: gradingAssignment.dueAt,
                  publishAt: gradingAssignment.publishAt,
                  latePolicy: gradingAssignment.latePolicy,
                  lateDeductPercent: gradingAssignment.lateDeductPercent,
                }}
                students={extensionRosterStudents}
                readOnly={isSubstituteReadOnly}
                onChanged={() => {
                  void listAssignmentSubmissions(gradingAssignment.id).then((res) => {
                    setSubmissions(res.submissions ?? []);
                  });
                }}
              />
            </Suspense>
          </ErrorBoundary>
        ) : isDesktopSplit ? (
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
                    const matchedAsgQuestion = gradingAssignment.questions?.find(
                      (item) => item.id === q.questionId,
                    );
                    const normalizedOptAnalytics = normalizeQuestionOptionAnalytics(
                      q,
                      matchedAsgQuestion?.options,
                    );
                    const optionDistribution = normalizedOptAnalytics.optionDistribution;
                    const mostConfusingDistractor = normalizedOptAnalytics.mostConfusingDistractor;
                    const hasDetailBreakdown =
                      optionDistribution.length > 0 ||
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
                              {optionDistribution.length > 0 ? (
                                <div className="space-y-2">
                                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs text-ink-muted">
                                    <span>选项分布</span>
                                    {mostConfusingDistractor ? (
                                      <Badge
                                        variant="destructive"
                                        className="max-w-full truncate text-xs"
                                        title={`最高干扰项：${mostConfusingDistractor}`}
                                        data-testid={`question-analytics-distractor-${q.questionId}`}
                                      >
                                        最高干扰项：{mostConfusingDistractor}
                                      </Badge>
                                    ) : null}
                                  </div>
                                  <div className="space-y-2">
                                    {optionDistribution.map((opt) => {
                                      const optLabel = `${opt.option}${opt.isCorrect ? " ✓" : ""}`;
                                      return (
                                        <div
                                          key={opt.option}
                                          className="space-y-1 text-xs tabular-nums"
                                          data-testid={`question-analytics-option-${q.questionId}-${opt.option}`}
                                        >
                                          <div className="flex items-center justify-between gap-2">
                                            <span
                                              className="min-w-0 flex-1 truncate font-mono font-bold text-ink"
                                              title={optLabel}
                                            >
                                              {optLabel}
                                            </span>
                                            <span className="shrink-0 text-right text-ink-muted">
                                              {opt.count}人 ({opt.percent.toFixed(0)}%)
                                            </span>
                                          </div>
                                          <div className="h-2 w-full overflow-hidden rounded-full bg-paper-shade">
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
                                        </div>
                                      );
                                    })}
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
                onClick={() => onOpenRecycleBin?.("assignment")}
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

      <Paper stock="paper" rules="none" seed="assignments-dir-paper" className="p-5">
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
                className="min-h-9 px-2.5 sm:min-h-0"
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
                className="min-h-9 px-2.5 sm:min-h-0"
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
                    className="min-h-9 px-2.5 text-xs sm:min-h-0 sm:h-7"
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
                          第 {idx + 1} 题 · {READONLY_QUESTION_TYPE_LABELS[q.type] ?? q.type}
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
      {!isSubstituteReadOnly && editorOpen ? (
        <ErrorBoundary
          scope="teacher-assignments-editor-drawer"
          variant="section"
          title="作业编辑器加载失败"
          description="请关闭后重试打开。"
          resetKeys={[editorOpen, editorSession.nonce]}
        >
          <Suspense
            fallback={<AssignmentLazyOverlayFallback label="正在按需加载全页作业编辑器..." />}
          >
            <LazyAssignmentEditorDrawer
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
          </Suspense>
        </ErrorBoundary>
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

      {/* 定向催交宽居中确认弹窗 */}
      {!isSubstituteReadOnly && remindTarget ? (
        <ErrorBoundary
          scope="teacher-assignments-remind-missing"
          variant="section"
          title="定向催交弹窗加载失败"
          description="请关闭后重试打开。"
          resetKeys={[remindTarget.id]}
        >
          <Suspense
            fallback={<AssignmentLazyOverlayFallback label="正在按需加载定向催交确认弹窗..." />}
          >
            <LazyRemindMissingDialog
              open={Boolean(remindTarget)}
              onOpenChange={(nextOpen) => {
                if (!nextOpen) setRemindTarget(null);
              }}
              assignment={remindTarget}
              classId={remindTarget.classId || activeClass?.id || selectedClassId}
            />
          </Suspense>
        </ErrorBoundary>
      ) : null}
    </div>
  );
}
