import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BookMarked,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Columns2,
  Download,
  Eye,
  FileText,
  FileUp,
  History,
  List,
  Lock,
  Paperclip,
  Play,
  RotateCcw,
  Save,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import type {
  AssignmentQuestion,
  Locale,
  StartAssignmentResponse,
  StudentAssignmentDetail,
  SubmissionVersionItem,
} from "@shared/types";
import {
  buildStorageDownloadUrl,
  importMistakeFromSubmission,
  isOfflineQueuedError,
  listSubmissionVersions,
  saveAssignmentDraft,
  startStudentAssignment,
  submitStudentAssignment,
  unsubmitStudentAssignment,
  uploadStorageFile,
} from "@/api";
import { useRegisterAssistantContext } from "@/features/agent/GlobalAssistantContext";
import type { PendingEntityFocus } from "@/lib/agent-store";
import { isAbortLikeError } from "@/lib/abort";
import { useLazyOverlayMount } from "@/hooks/use-lazy-overlay-mount";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";
import { ReadAloudButton } from "@/features/shared/ReadAloudButton";
import { InAppDocumentPreviewDialog } from "@/features/shared/InAppDocumentPreviewDialog";
import { VoiceAudioBubble } from "@/features/shared/VoiceAudioBubble";
import {
  StudentAnnotatedPhotoComparison,
  resolveSubmissionAttachmentKeys,
} from "@/components/assignments/PhotoAnnotationCanvas";
import {
  stripSubjectToolBlocksForSpeech,
  SubjectToolContentRenderer,
} from "@/features/subject-tools";
import {
  extractSubjectToolBlocks,
  removeSubjectToolBlockAt,
  replaceSubjectToolBlockAt,
  type SubjectToolBlockMatch,
} from "@/features/subject-tools/block-codec";
import {
  clearStudentAssignmentDraft,
  isLocalDraftNewerThanServer,
  normalizeDraftAttachmentKeys,
  readStudentAssignmentDraft,
  writeStudentAssignmentDraft,
} from "@/lib/student-assignment-draft";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { RichMarkdownMath } from "@/components/ui/rich-markdown-math";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ClassCommentThread } from "@/features/shared/ClassCommentThread";
import {
  AssignmentDeadlineCalendar,
  type CalendarAssignmentItem,
} from "@/features/shared/AssignmentDeadlineCalendar";
import { formatShortMonthDayTime } from "@/lib/datetime";
import { buildWorkspaceHashUrl } from "@/lib/url-routing";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import { useI18nNamespace } from "@/i18n/context";
import { StudentSubjectToolsDrawer } from "./StudentSubjectToolsDrawer";
import {
  formatSecondsClock,
  type StudentTabId,
  type TutorLaunchContext,
} from "./shared";

export interface ExamCountdownBadgeProps {
  deadlineMs: number;
  clockOffsetMs?: number;
  onExpire?: () => void;
}

function computeRemainingSeconds(deadlineMs: number, clockOffsetMs = 0): number {
  const remainingMs = deadlineMs - (Date.now() + clockOffsetMs);
  return Math.max(0, Math.ceil(remainingMs / 1000));
}

/**
 * 限时测验独立倒计时叶子组件：
 * 仅在叶子内部维护 1 秒定时器与紧急告警态，避免触发父级千行答题视图的每秒全量重渲染，
 * 并在浏览器从后台切回前台（visibilitychange）时立即补检到期。
 */
export const ExamCountdownBadge = memo(function ExamCountdownBadge({
  deadlineMs,
  clockOffsetMs = 0,
  onExpire,
}: ExamCountdownBadgeProps) {
  const [remainingSeconds, setRemainingSeconds] = useState<number>(() =>
    computeRemainingSeconds(deadlineMs, clockOffsetMs),
  );
  const onExpireRef = useRef(onExpire);
  const expiredDeadlineRef = useRef<number | null>(null);

  useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  useEffect(() => {
    const checkAndSync = (): boolean => {
      const next = computeRemainingSeconds(deadlineMs, clockOffsetMs);
      setRemainingSeconds((prev) => (prev === next ? prev : next));
      if (next <= 0) {
        if (expiredDeadlineRef.current !== deadlineMs) {
          expiredDeadlineRef.current = deadlineMs;
          onExpireRef.current?.();
        }
        return true;
      }
      return false;
    };

    if (checkAndSync()) {
      return;
    }

    const timer = setInterval(() => {
      if (checkAndSync()) {
        clearInterval(timer);
      }
    }, 1000);

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        if (checkAndSync()) {
          clearInterval(timer);
        }
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [deadlineMs, clockOffsetMs]);

  const isUrgent = remainingSeconds < 300;
  const formattedTime = formatSecondsClock(remainingSeconds);
  const inkTone = isUrgent ? "red" : "ink-you";

  return (
    <span
      role="timer"
      aria-label={
        isUrgent ? `剩余时间 ${formattedTime}（不足 5 分钟）` : `剩余时间 ${formattedTime}`
      }
      data-testid="exam-countdown-badge"
      data-urgent={isUrgent ? "true" : "false"}
      data-text={formattedTime}
      data-ink={inkTone}
      className={`ll-num inline-flex h-[30px] min-w-[84px] shrink-0 -rotate-2 items-center justify-center rounded-[3px] border-[1.5px] px-2.5 font-mono text-xs font-bold tabular-nums shadow-[inset_0_0_0_1px_color-mix(in_srgb,currentColor_28%,transparent)] transition-colors select-none ${
        isUrgent
          ? "border-red bg-red/5 text-red"
          : "border-ink-you bg-ink-you/5 text-ink-you"
      }`}
    >
      {formattedTime}
    </span>
  );
});

export interface StudentAssignmentsViewProps {
  assignments: StudentAssignmentDetail[];
  /** 作业列表是否已完成服务端加载（用于区分尚未加载与深链作业不存在） */
  assignmentsLoaded?: boolean;
  userId?: string | null;
  studentId?: string | null;
  studentName?: string | null;
  initialAssignmentId?: string | null;
  onClearInitialAssignment?: () => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: () => void;
  onRefreshHub?: () => void;
  onNavigateTab?: (tab: StudentTabId) => void;
  onNavigateMistakes?: () => void;
  onLaunchTutor?: (ctx?: TutorLaunchContext) => void;
  onExamLockChange?: (locked: boolean) => void;
  onExamBannerVisibleChange?: (visible: boolean) => void;
}

type StatusFilter = "pending" | "submitted" | "graded";

const STEM_SYMBOLS = [
  "±",
  "×",
  "÷",
  "√",
  "²",
  "³",
  "π",
  "≤",
  "≥",
  "≠",
  "∠",
  "△",
  "⊥",
  "∥",
  "°",
  "∞",
  "→",
] as const;

interface StemLatexTemplate {
  id: string;
  label: string;
  snippet: string;
  selectPlaceholder?: string;
}

const STEM_LATEX_TEMPLATES: readonly StemLatexTemplate[] = [
  { id: "frac", label: "分式", snippet: "$\\frac{a}{b}$", selectPlaceholder: "a" },
  { id: "sqrt", label: "根号", snippet: "$\\sqrt{x}$", selectPlaceholder: "x" },
  { id: "pow", label: "上标", snippet: "$x^{2}$", selectPlaceholder: "2" },
  { id: "sub", label: "下标", snippet: "$a_{n}$", selectPlaceholder: "n" },
  {
    id: "cases",
    label: "方程组",
    snippet: "$$\\begin{cases} x + y = 1 \\\\ x - y = 0 \\end{cases}$$",
    selectPlaceholder: "x + y = 1",
  },
  { id: "sum", label: "求和", snippet: "$\\sum_{i=1}^{n} a_i$", selectPlaceholder: "a_i" },
  { id: "int", label: "积分", snippet: "$\\int_{a}^{b} f(x)\\,dx$", selectPlaceholder: "f(x)" },
  {
    id: "chem-arrow",
    label: "化学箭头",
    snippet: "$\\xrightarrow{\\Delta}$",
    selectPlaceholder: "\\Delta",
  },
  { id: "block", label: "块级公式", snippet: "$$y = kx + b$$", selectPlaceholder: "y = kx + b" },
];

type StemEditorMode = "split" | "edit" | "preview";

const SUBJECTIVE_DRAFT_COMMIT_MS = 300;

const STUDENT_ASSIGNMENT_CARD_SEED_POOL = [
  "student-asg-card-pool-0",
  "student-asg-card-pool-1",
  "student-asg-card-pool-2",
  "student-asg-card-pool-3",
  "student-asg-card-pool-4",
  "student-asg-card-pool-5",
] as const;

export function getAssignmentCardPoolSeed(assignmentId: string): string {
  let hash = 0;
  for (let i = 0; i < assignmentId.length; i += 1) {
    hash = (hash * 31 + assignmentId.charCodeAt(i)) >>> 0;
  }
  return STUDENT_ASSIGNMENT_CARD_SEED_POOL[hash % STUDENT_ASSIGNMENT_CARD_SEED_POOL.length];
}

function safeBuildStorageUrl(key: string, disposition: "inline" | "attachment"): string {
  if (typeof buildStorageDownloadUrl === "function") {
    return buildStorageDownloadUrl(key, disposition);
  }
  return `/api/storage/download?key=${encodeURIComponent(key)}&disposition=${disposition}`;
}

function getAttachmentDisplayName(key: string): string {
  const name = key.split("/").pop();
  return name && name.trim() ? name : key;
}

function isImageAttachmentKey(key: string): boolean {
  return /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(key.split("?")[0] ?? key);
}

function isPdfAttachmentKey(key: string): boolean {
  return /\.pdf$/i.test(key.split("?")[0] ?? key);
}

function formatVersionTriggerLabel(triggerEvent: string): string {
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
    default:
      return "历史版本";
  }
}

const STEM_SUBJECT_PATTERN =
  /数学|物理|化学|生物|科学|几何|代数|函数|方程|力学|电学|微积分|数理|理工|math|physics|chemistry|biology|science|stem|algebra|geometry|calculus/i;

const NON_STEM_SUBJECT_PATTERN =
  /语文|英语|历史|地理|政治|道德与法治|音乐|美术|体育|写作|作文|chinese|english|history|geography|literature|politics/i;

/**
 * 根据作业的课程、班级与标题元数据判断是否为理科作业，以决定 STEM 符号栏是否默认展开。
 */
export function isStemAssignment(
  asg: Pick<
    StudentAssignmentDetail,
    "courseNameZh" | "courseNameEn" | "className" | "classNameEn" | "titleZh" | "titleEn"
  >,
): boolean {
  const courseClassMeta = `${asg.courseNameZh ?? ""} ${asg.courseNameEn ?? ""} ${asg.className ?? ""} ${asg.classNameEn ?? ""}`;
  if (STEM_SUBJECT_PATTERN.test(courseClassMeta)) {
    return true;
  }
  if (NON_STEM_SUBJECT_PATTERN.test(courseClassMeta)) {
    return false;
  }
  const titleMeta = `${asg.titleZh ?? ""} ${asg.titleEn ?? ""}`;
  return STEM_SUBJECT_PATTERN.test(titleMeta);
}

const DRAFT_AUTOSAVE_DEBOUNCE_MS = 1500;

export function canOpenStudentPrivateComments(
  assignment: Pick<StudentAssignmentDetail, "submissionId" | "submissionStatus">,
): boolean {
  return Boolean(assignment.submissionId && assignment.submissionStatus !== "pending");
}

export function getAssignmentCountStampText(count: number, locale: Locale = "zh-CN"): string {
  return locale === "en" ? `${count} TASKS` : `共 ${count} 项`;
}

export function getAssignmentStatusStamp(
  asg: Pick<
    StudentAssignmentDetail,
    "submissionStatus" | "score" | "isOverdue" | "assignmentType"
  >,
  locale: Locale = "zh-CN",
): {
  text: string;
  labelZh: string;
  ink: "ink" | "ink-you" | "red" | "green";
} {
  const isEn = locale === "en";
  if (asg.submissionStatus === "graded") {
    return {
      text:
        asg.score !== null
          ? isEn
            ? `${asg.score} PTS`
            : `${asg.score} 分`
          : isEn
            ? "GRADED"
            : "已批改",
      labelZh: asg.score !== null ? `已批改 ${asg.score} 分` : "已批改",
      ink: "red",
    };
  }
  if (asg.submissionStatus === "submitted") {
    return { text: isEn ? "DONE" : "已提交", labelZh: "已提交", ink: "green" };
  }
  if (asg.submissionStatus === "returned") {
    return { text: isEn ? "REDO" : "待订正", labelZh: "待订正", ink: "red" };
  }
  if (asg.isOverdue) {
    return { text: isEn ? "LATE" : "已逾期", labelZh: "已逾期", ink: "red" };
  }
  return {
    text:
      asg.assignmentType === "quiz"
        ? isEn
          ? "QUIZ"
          : "限时测"
        : isEn
          ? "TODO"
          : "待完成",
    labelZh: asg.assignmentType === "quiz" ? "限时测验" : "待完成",
    ink: "ink-you",
  };
}

/** 仅当某题存在有效的分题数字评分时才渲染红/绿得分徽章，避免总分批改答卷误显 0 / Y 分红标 */
export function hasValidQuestionEarnedScore(
  grade?: QuestionGradeRecord | null,
): grade is QuestionGradeRecord & { earnedPoints: number } {
  return Boolean(
    grade && typeof grade.earnedPoints === "number" && Number.isFinite(grade.earnedPoints),
  );
}

/** 判断已录入分题得分的题目是否达到绿色/正常样式 */
export function isQuestionGradePassing(
  grade: QuestionGradeRecord & { earnedPoints: number },
): boolean {
  if (typeof grade.isCorrect === "boolean") {
    return grade.isCorrect;
  }
  return grade.maxPoints > 0 ? grade.earnedPoints / grade.maxPoints >= 0.6 : grade.earnedPoints > 0;
}

/** 只读视图下空分题作答提示：若下方补充解答区有内容则引导查看补充解答区 */
export function resolveReadonlyEmptyQuestionAnswerHint(hasSupplementaryContent: boolean): string {
  return hasSupplementaryContent ? "作答见下方补充解答区" : "未单独填写分题作答";
}

/** 退回订正对照区上次原答案回退文案：仅当分题答案与补充解答均为空时才提示「（上次未作答）」 */
export function resolvePreviousQuestionAnswerFallback(
  prevAnswer: string,
  prevSupplementaryContent: string,
): string | null {
  if (prevAnswer.trim().length > 0) {
    return null;
  }
  if (prevSupplementaryContent.trim().length > 0) {
    return "见下方补充解答对照区";
  }
  return "（上次未作答）";
}

/** 格式化作业卡片题目数量标签：0 题时区分互动探究任务与自由作答题 */
export function formatAssignmentQuestionCountLabel(
  asg: Pick<StudentAssignmentDetail, "questions" | "descriptionZh">,
): string {
  const count = asg.questions?.length ?? 0;
  if (count > 0) {
    return `题目数：${count} 题`;
  }
  const desc = asg.descriptionZh ?? "";
  if (desc.includes("```subject-tool") || extractSubjectToolBlocks(desc).length > 0) {
    return "互动探究任务";
  }
  return "自由作答题";
}

/** 格式化限时测验开考前确认框题量与满分摘要：0 题时改为开放作答题型 */
export function formatQuizStartGateSummary(questionCount: number, maxScore: number): string {
  if (questionCount > 0) {
    return `本测验共 ${questionCount} 道题，满分 ${maxScore} 分。`;
  }
  return `本测验为开放作答题型，满分 ${maxScore} 分。`;
}

export type TimedQuizBannerState = "none" | "preparing" | "active";

/** 区分限时测验开考前准备态（无有效 startedAt）与正式开考进行中态 */
export function resolveTimedQuizBannerState(params: {
  assignmentType?: StudentAssignmentDetail["assignmentType"] | null;
  submissionStatus?: StudentAssignmentDetail["submissionStatus"] | null;
  startedAt?: string | null;
}): TimedQuizBannerState {
  if (params.assignmentType !== "quiz") return "none";
  const editable =
    params.submissionStatus === "pending" || params.submissionStatus === "returned";
  if (!editable) return "none";
  if (params.submissionStatus === "pending" && !params.startedAt) {
    return "preparing";
  }
  return "active";
}

function isMultipleChoiceQuestion(q: AssignmentQuestion): boolean {
  return q.type === "multiple_choice" || Boolean(q.allowMultiple);
}

function isSingleChoiceQuestion(q: AssignmentQuestion): boolean {
  return q.type === "single_choice" || (q.type === "multiple-choice" && !q.allowMultiple);
}

export interface QuizSubjectiveQuestionHandle {
  applyExternalValue: (value: string) => void;
}

type QuestionGradeRecord = NonNullable<StudentAssignmentDetail["questionGrades"]>[number];

export interface QuizQuestionCardProps {
  question: AssignmentQuestion;
  index: number;
  answer: string;
  prevAnswer: string;
  prevSupplementaryContent?: string;
  hasSupplementaryContent?: boolean;
  isReturned: boolean;
  showRevisionCompare: boolean;
  canEditAnswers: boolean;
  canUseSubjectTools: boolean;
  stemBarOpen: boolean;
  assignmentSubject: string;
  grade?: QuestionGradeRecord;
  hydrationKey: string;
  onDraftMirrorChange: (questionId: string, value: string) => void;
  onCommitAnswer: (questionId: string, value: string) => void;
  onQuestionFocus: (questionId: string) => void;
  onRegisterTextarea: (questionId: string, el: HTMLTextAreaElement | null) => void;
  onRegisterSubjectiveHandle: (
    questionId: string,
    handle: QuizSubjectiveQuestionHandle | null,
  ) => void;
}

/**
 * 试卷单题独立作答卡片（React.memo 隔离边界）：
 * - 单选/多选/判断题直接提交稳定按题回调，避免影响其他兄弟题目卡片；
 * - 主观题内部维护本地草稿态（按键即时上屏），同步更新父级 ref 镜像供交卷与自动保存读取，
 *   通过节流/失焦同步回父级状态，并使用 useDeferredValue 延迟公式与教具预览渲染。
 */
export const QuizQuestionCard = memo(function QuizQuestionCard({
  question: q,
  index: idx,
  answer,
  prevAnswer,
  prevSupplementaryContent = "",
  hasSupplementaryContent = false,
  isReturned,
  showRevisionCompare,
  canEditAnswers,
  canUseSubjectTools,
  stemBarOpen,
  assignmentSubject,
  grade,
  hydrationKey,
  onDraftMirrorChange,
  onCommitAnswer,
  onQuestionFocus,
  onRegisterTextarea,
  onRegisterSubjectiveHandle,
}: QuizQuestionCardProps) {
  const isSingleChoice = isSingleChoiceQuestion(q) && Boolean(q.options && q.options.length > 0);
  const isMultipleChoice =
    !isSingleChoice && isMultipleChoiceQuestion(q) && Boolean(q.options && q.options.length > 0);
  const isTrueFalse = !isSingleChoice && !isMultipleChoice && q.type === "true_false";
  const isSubjectiveQuestion = !isSingleChoice && !isMultipleChoice && !isTrueFalse;

  const [localValue, setLocalValue] = useState<string>(answer);
  const localValueRef = useRef<string>(answer);
  const lastCommittedRef = useRef<string>(answer);
  const prevHydrationKeyRef = useRef<string>(hydrationKey);
  const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearCommitTimer = useCallback(() => {
    if (commitTimerRef.current !== null) {
      clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!isSubjectiveQuestion) {
      localValueRef.current = answer;
      lastCommittedRef.current = answer;
      prevHydrationKeyRef.current = hydrationKey;
      return;
    }
    if (prevHydrationKeyRef.current !== hydrationKey) {
      prevHydrationKeyRef.current = hydrationKey;
      clearCommitTimer();
      localValueRef.current = answer;
      lastCommittedRef.current = answer;
      setLocalValue(answer);
      return;
    }
    if (answer !== lastCommittedRef.current) {
      clearCommitTimer();
      localValueRef.current = answer;
      lastCommittedRef.current = answer;
      setLocalValue(answer);
    }
  }, [answer, clearCommitTimer, hydrationKey, isSubjectiveQuestion]);

  useEffect(() => {
    if (!isSubjectiveQuestion) return;
    const handle: QuizSubjectiveQuestionHandle = {
      applyExternalValue: (nextVal: string) => {
        clearCommitTimer();
        localValueRef.current = nextVal;
        lastCommittedRef.current = nextVal;
        setLocalValue(nextVal);
      },
    };
    onRegisterSubjectiveHandle(q.id, handle);
    return () => {
      clearCommitTimer();
      onRegisterSubjectiveHandle(q.id, null);
    };
  }, [clearCommitTimer, isSubjectiveQuestion, onRegisterSubjectiveHandle, q.id]);

  const deferredSubjectiveValue = useDeferredValue(localValue);

  const handleTextareaRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      onRegisterTextarea(q.id, el);
    },
    [onRegisterTextarea, q.id],
  );

  const handleTextareaFocus = useCallback(() => {
    onQuestionFocus(q.id);
  }, [onQuestionFocus, q.id]);

  const handleSubjectiveChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const next = e.target.value;
      localValueRef.current = next;
      setLocalValue(next);
      onDraftMirrorChange(q.id, next);
      clearCommitTimer();
      commitTimerRef.current = setTimeout(() => {
        commitTimerRef.current = null;
        const latest = localValueRef.current;
        if (latest !== lastCommittedRef.current) {
          lastCommittedRef.current = latest;
          onCommitAnswer(q.id, latest);
        }
      }, SUBJECTIVE_DRAFT_COMMIT_MS);
    },
    [clearCommitTimer, onCommitAnswer, onDraftMirrorChange, q.id],
  );

  const handleSubjectiveBlur = useCallback(() => {
    clearCommitTimer();
    const latest = localValueRef.current;
    if (latest !== lastCommittedRef.current) {
      lastCommittedRef.current = latest;
      onCommitAnswer(q.id, latest);
    }
  }, [clearCommitTimer, onCommitAnswer, q.id]);

  const handleBlockStateChange = useCallback(
    (match: SubjectToolBlockMatch, nextState: unknown) => {
      const next = replaceSubjectToolBlockAt(localValueRef.current, match, nextState);
      if (next === localValueRef.current) return;
      clearCommitTimer();
      localValueRef.current = next;
      lastCommittedRef.current = next;
      setLocalValue(next);
      onDraftMirrorChange(q.id, next);
      onCommitAnswer(q.id, next);
    },
    [clearCommitTimer, onCommitAnswer, onDraftMirrorChange, q.id],
  );

  const handleRemoveBlock = useCallback(
    (match: SubjectToolBlockMatch) => {
      const next = removeSubjectToolBlockAt(localValueRef.current, match);
      if (next === localValueRef.current) return;
      clearCommitTimer();
      localValueRef.current = next;
      lastCommittedRef.current = next;
      setLocalValue(next);
      onDraftMirrorChange(q.id, next);
      onCommitAnswer(q.id, next);
    },
    [clearCommitTimer, onCommitAnswer, onDraftMirrorChange, q.id],
  );

  const effectiveVal = isSubjectiveQuestion ? localValue : answer;
  const isQuestionModified = isReturned && effectiveVal.trim() !== prevAnswer.trim();
  const selectedMulti = useMemo(
    () =>
      answer
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    [answer],
  );
  const showQuestionFormulaPreview =
    isSubjectiveQuestion &&
    deferredSubjectiveValue.trim().length > 0 &&
    (deferredSubjectiveValue.includes("$") ||
      deferredSubjectiveValue.includes("```subject-tool") ||
      stemBarOpen);

  return (
    <Paper
      stock="slip"
      seed={`question-${q.id}`}
      className="space-y-3 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-baseline gap-1 font-hand text-base font-bold text-ink">
          <span className="shrink-0">第 {idx + 1} 题：</span>
          <RichMarkdownMath
            content={q.prompt}
            className="min-w-0 flex-1 font-hand text-base font-bold text-ink"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isQuestionModified ? (
            <Badge
              variant="secondary"
              data-testid={`question-modified-badge-${q.id}`}
            >
              已修改
            </Badge>
          ) : null}
          <Badge variant="outline">{q.points} 分</Badge>
          {hasValidQuestionEarnedScore(grade) ? (
            <Badge
              variant={isQuestionGradePassing(grade) ? "secondary" : "destructive"}
              data-testid={`question-score-badge-${q.id}`}
            >
              {grade.earnedPoints} / {grade.maxPoints} 分
            </Badge>
          ) : null}
        </div>
      </div>

      {isReturned && showRevisionCompare ? (
        <div
          data-testid={`question-prev-answer-${q.id}`}
          className="rounded-sm border border-dashed border-line-soft bg-paper-shade/40 px-3 py-2 text-xs text-ink-soft"
        >
          <span className="font-bold text-ink-muted">上次原答案：</span>
          {prevAnswer.trim() ? (
            <RichMarkdownMath
              content={prevAnswer}
              compact
              className="mt-1 text-ink-soft"
            />
          ) : (
            <span className="text-ink-muted">
              {resolvePreviousQuestionAnswerFallback(prevAnswer, prevSupplementaryContent)}
            </span>
          )}
        </div>
      ) : null}

      {isSingleChoice && q.options ? (
        <RadioGroup
          value={answer}
          onValueChange={(val) => {
            onQuestionFocus(q.id);
            onCommitAnswer(q.id, val);
          }}
          disabled={!canEditAnswers}
          className="space-y-2"
        >
          {q.options.map((opt, oIdx) => {
            const optKey = q.optionKeys?.[oIdx] ?? String.fromCharCode(65 + oIdx);
            return (
              <div key={optKey} className="flex items-start gap-2.5">
                <RadioGroupItem
                  value={optKey}
                  id={`${q.id}-${optKey}`}
                  className="mt-0.5"
                />
                <Label
                  htmlFor={`${q.id}-${optKey}`}
                  className="flex min-w-0 flex-1 cursor-pointer items-start gap-1.5 text-sm leading-relaxed"
                >
                  <span className="shrink-0 font-bold">{optKey}.</span>
                  <RichMarkdownMath
                    content={opt}
                    compact
                    className="min-w-0 flex-1 text-sm"
                  />
                </Label>
              </div>
            );
          })}
        </RadioGroup>
      ) : isMultipleChoice && q.options ? (
        <div className="space-y-2">
          {q.options.map((opt, oIdx) => {
            const optKey = q.optionKeys?.[oIdx] ?? String.fromCharCode(65 + oIdx);
            const checked = selectedMulti.includes(optKey);
            return (
              <div key={optKey} className="flex items-start gap-2.5">
                <Checkbox
                  id={`${q.id}-${optKey}`}
                  checked={checked}
                  disabled={!canEditAnswers}
                  className="mt-0.5"
                  onCheckedChange={(nextChecked) => {
                    onQuestionFocus(q.id);
                    const nextSet = new Set(selectedMulti);
                    if (nextChecked) nextSet.add(optKey);
                    else nextSet.delete(optKey);
                    onCommitAnswer(q.id, Array.from(nextSet).sort().join(","));
                  }}
                />
                <Label
                  htmlFor={`${q.id}-${optKey}`}
                  className="flex min-w-0 flex-1 cursor-pointer items-start gap-1.5 text-sm leading-relaxed"
                >
                  <span className="shrink-0 font-bold">{optKey}.</span>
                  <RichMarkdownMath
                    content={opt}
                    compact
                    className="min-w-0 flex-1 text-sm"
                  />
                </Label>
              </div>
            );
          })}
        </div>
      ) : isTrueFalse ? (
        <RadioGroup
          value={answer}
          onValueChange={(val) => {
            onQuestionFocus(q.id);
            onCommitAnswer(q.id, val);
          }}
          disabled={!canEditAnswers}
          className="flex flex-wrap gap-6"
        >
          <div className="flex items-center gap-2">
            <RadioGroupItem value="true" id={`${q.id}-true`} />
            <Label htmlFor={`${q.id}-true`}>正确（√）</Label>
          </div>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="false" id={`${q.id}-false`} />
            <Label htmlFor={`${q.id}-false`}>错误（×）</Label>
          </div>
        </RadioGroup>
      ) : (
        <div className="space-y-2">
          {!canEditAnswers && !localValue.trim() ? (
            <div
              data-testid={`question-readonly-empty-${q.id}`}
              className="rounded-sm border border-dashed border-line-soft bg-paper-shade/35 px-3 py-2.5 text-xs text-ink-muted"
            >
              {resolveReadonlyEmptyQuestionAnswerHint(hasSupplementaryContent)}
            </div>
          ) : (
            <Textarea
              ref={handleTextareaRef}
              data-testid={`question-textarea-${q.id}`}
              value={localValue}
              onFocus={handleTextareaFocus}
              onChange={handleSubjectiveChange}
              onBlur={handleSubjectiveBlur}
              disabled={!canEditAnswers}
              rows={3}
              placeholder={
                canEditAnswers
                  ? "在此写下你的解题步骤与答案（支持 $LaTeX$ 公式）..."
                  : undefined
              }
            />
          )}
          {showQuestionFormulaPreview ? (
            <div
              data-testid={`question-live-preview-${q.id}`}
              className="rounded-sm border border-line-soft bg-paper-shade/30 p-3"
            >
              <p className="mb-1.5 text-xs font-bold text-ink-muted">
                {canEditAnswers ? "实时公式与教具预览" : "已提交作答预览"}
              </p>
              <SubjectToolContentRenderer
                content={deferredSubjectiveValue}
                subject={assignmentSubject}
                mode={canUseSubjectTools ? "interactive" : "readonly"}
                onBlockStateChange={canUseSubjectTools ? handleBlockStateChange : undefined}
                onRemoveBlock={canUseSubjectTools ? handleRemoveBlock : undefined}
              />
            </div>
          ) : null}
        </div>
      )}

      {grade?.comment ? (
        <div className="flex flex-wrap items-baseline gap-1 text-xs text-red">
          <span className="shrink-0 font-bold">老师批注：</span>
          <RichMarkdownMath
            content={grade.comment}
            compact
            className="min-w-0 flex-1 text-xs text-red"
          />
        </div>
      ) : null}
    </Paper>
  );
});

export interface AnswerEditorHandle {
  applyExternalValue: (value: string) => void;
}

export interface AnswerEditorPaneProps {
  assignmentId: string;
  initialAnswer: string;
  hydrationKey: string;
  defaultStemEditorMode: StemEditorMode;
  hasQuestions: boolean;
  isReturned: boolean;
  showRevisionCompare: boolean;
  baselineContent: string;
  canEditAnswers: boolean;
  canUseSubjectTools: boolean;
  assignmentSubject: string;
  revisionLeftPane?: ReactNode;
  onDraftMirrorChange: (value: string) => void;
  onCommitAnswer: (value: string) => void;
  onEssayFocus: () => void;
  onRegisterTextarea: (el: HTMLTextAreaElement | null) => void;
  onRegisterHandle: (handle: AnswerEditorHandle | null) => void;
}

/**
 * 综合主观作答区独立编辑边界（React.memo 隔离）：
 * - 内部维护本地输入草稿态与 useDeferredValue 延迟预览，逐键输入零根组件重渲染；
 * - 仅在预览区实际可见（非 edit 模式或移动端切至 preview 页签）时挂载 SubjectToolContentRenderer，
 *   避免默认编辑态在后台持续解析 KaTeX；
 * - 暴露命令式句柄供 STEM 公式模板、符号栏与互动教具外部回写，并稳定化下游块编辑回调。
 */
export const AnswerEditorPane = memo(function AnswerEditorPane({
  assignmentId,
  initialAnswer,
  hydrationKey,
  defaultStemEditorMode,
  hasQuestions,
  isReturned,
  showRevisionCompare,
  baselineContent,
  canEditAnswers,
  canUseSubjectTools,
  assignmentSubject,
  revisionLeftPane,
  onDraftMirrorChange,
  onCommitAnswer,
  onEssayFocus,
  onRegisterTextarea,
  onRegisterHandle,
}: AnswerEditorPaneProps) {
  const [localValue, setLocalValue] = useState<string>(initialAnswer);
  const localValueRef = useRef<string>(initialAnswer);
  const lastCommittedRef = useRef<string>(initialAnswer);
  const prevHydrationKeyRef = useRef<string>(hydrationKey);
  const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [stemEditorMode, setStemEditorMode] = useState<StemEditorMode>(defaultStemEditorMode);
  const [mobileEditorTab, setMobileEditorTab] = useState<"edit" | "preview">("edit");
  const prevAssignmentIdRef = useRef<string>(assignmentId);

  const clearCommitTimer = useCallback(() => {
    if (commitTimerRef.current !== null) {
      clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (prevAssignmentIdRef.current !== assignmentId) {
      prevAssignmentIdRef.current = assignmentId;
      setStemEditorMode(defaultStemEditorMode);
      setMobileEditorTab("edit");
    }
  }, [assignmentId, defaultStemEditorMode]);

  useEffect(() => {
    if (prevHydrationKeyRef.current !== hydrationKey) {
      prevHydrationKeyRef.current = hydrationKey;
      clearCommitTimer();
      localValueRef.current = initialAnswer;
      lastCommittedRef.current = initialAnswer;
      setLocalValue(initialAnswer);
    }
  }, [clearCommitTimer, hydrationKey, initialAnswer]);

  useEffect(() => {
    const handle: AnswerEditorHandle = {
      applyExternalValue: (nextVal: string) => {
        clearCommitTimer();
        localValueRef.current = nextVal;
        lastCommittedRef.current = nextVal;
        setLocalValue(nextVal);
      },
    };
    onRegisterHandle(handle);
    return () => {
      clearCommitTimer();
      onRegisterHandle(null);
    };
  }, [clearCommitTimer, onRegisterHandle]);

  const deferredValue = useDeferredValue(localValue);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const next = e.target.value;
      localValueRef.current = next;
      setLocalValue(next);
      onDraftMirrorChange(next);
      clearCommitTimer();
      commitTimerRef.current = setTimeout(() => {
        commitTimerRef.current = null;
        const latest = localValueRef.current;
        if (latest !== lastCommittedRef.current) {
          lastCommittedRef.current = latest;
          onCommitAnswer(latest);
        }
      }, SUBJECTIVE_DRAFT_COMMIT_MS);
    },
    [clearCommitTimer, onCommitAnswer, onDraftMirrorChange],
  );

  const handleBlur = useCallback(() => {
    clearCommitTimer();
    const latest = localValueRef.current;
    if (latest !== lastCommittedRef.current) {
      lastCommittedRef.current = latest;
      onCommitAnswer(latest);
    }
  }, [clearCommitTimer, onCommitAnswer]);

  const handleBlockStateChange = useCallback(
    (match: SubjectToolBlockMatch, nextState: unknown) => {
      const next = replaceSubjectToolBlockAt(localValueRef.current, match, nextState);
      if (next === localValueRef.current) return;
      clearCommitTimer();
      localValueRef.current = next;
      lastCommittedRef.current = next;
      setLocalValue(next);
      onDraftMirrorChange(next);
      onCommitAnswer(next);
    },
    [clearCommitTimer, onCommitAnswer, onDraftMirrorChange],
  );

  const handleRemoveBlock = useCallback(
    (match: SubjectToolBlockMatch) => {
      const next = removeSubjectToolBlockAt(localValueRef.current, match);
      if (next === localValueRef.current) return;
      clearCommitTimer();
      localValueRef.current = next;
      lastCommittedRef.current = next;
      setLocalValue(next);
      onDraftMirrorChange(next);
      onCommitAnswer(next);
    },
    [clearCommitTimer, onCommitAnswer, onDraftMirrorChange],
  );

  const isEssayModifiedFromBaseline =
    isReturned && localValue.trim() !== baselineContent.trim();
  const isPreviewVisible = stemEditorMode !== "edit" || mobileEditorTab === "preview";

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Label
            htmlFor="student-assignment-essay"
            className="font-hand text-base font-bold text-ink"
          >
            {hasQuestions ? "补充解答过程 / 纸质作业说明" : "活页作答区"}
          </Label>
          {isEssayModifiedFromBaseline ? (
            <Badge variant="secondary" data-testid="essay-modified-badge">
              已修改
            </Badge>
          ) : null}
        </div>

        {/* 桌面端三模式切换 + 移动端双标签页切换 */}
        {canEditAnswers ? (
          <div className="flex items-center gap-1.5">
            <div
              className="hidden items-center gap-1 md:flex"
              data-testid="stem-editor-mode-toggle"
            >
              {(
                [
                  { id: "split", label: "分栏实时预览" },
                  { id: "edit", label: "仅编辑" },
                  { id: "preview", label: "仅预览" },
                ] as const
              ).map((opt) => (
                <Button
                  key={opt.id}
                  type="button"
                  size="sm"
                  variant={stemEditorMode === opt.id ? "secondary" : "ghost"}
                  className="h-7 px-2 text-xs"
                  data-testid={`stem-mode-${opt.id}`}
                  onClick={() => setStemEditorMode(opt.id)}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
            <div
              className="flex items-center gap-1 md:hidden"
              data-testid="stem-mobile-tab-toggle"
            >
              <Button
                type="button"
                size="sm"
                variant={mobileEditorTab === "edit" ? "secondary" : "ghost"}
                className="h-7 px-2.5 text-xs"
                onClick={() => setMobileEditorTab("edit")}
              >
                编辑
              </Button>
              <Button
                type="button"
                size="sm"
                variant={mobileEditorTab === "preview" ? "secondary" : "ghost"}
                className="h-7 px-2.5 text-xs"
                onClick={() => setMobileEditorTab("preview")}
              >
                实时预览
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      {/* 打回订正并排对照模式 vs 常规理科分栏模式 vs 只读态 */}
      {isReturned && showRevisionCompare ? (
        <div
          className="grid grid-cols-1 gap-4 lg:grid-cols-2"
          data-testid="revision-compare-panel"
        >
          {revisionLeftPane}

          {/* 右侧：本次订正编辑区与实时预览 */}
          <div className="space-y-3" data-testid="revision-current-editor">
            <Textarea
              ref={onRegisterTextarea}
              id="student-assignment-essay"
              value={localValue}
              onFocus={onEssayFocus}
              onChange={handleChange}
              onBlur={handleBlur}
              disabled={!canEditAnswers}
              rows={6}
              placeholder="对照左侧上次答案与老师批注，在此完成订正作答（支持 $LaTeX$ 公式）..."
            />
            {deferredValue.trim() ? (
              <div
                data-testid="stem-live-preview-pane"
                className="rounded-sm border border-line-soft bg-paper-shade/30 p-3.5"
              >
                <p className="mb-1.5 text-xs font-bold text-ink-muted">
                  本次订正实时公式与教具预览
                </p>
                <SubjectToolContentRenderer
                  content={deferredValue}
                  subject={assignmentSubject}
                  mode={canUseSubjectTools ? "interactive" : "readonly"}
                  onBlockStateChange={canUseSubjectTools ? handleBlockStateChange : undefined}
                  onRemoveBlock={canUseSubjectTools ? handleRemoveBlock : undefined}
                />
              </div>
            ) : null}
          </div>
        </div>
      ) : canEditAnswers ? (
        <div
          className={
            stemEditorMode === "split"
              ? "grid grid-cols-1 gap-4 md:grid-cols-2"
              : "grid grid-cols-1 gap-4"
          }
        >
          <div
            className={
              stemEditorMode === "preview"
                ? "hidden"
                : mobileEditorTab === "preview"
                  ? "hidden md:block"
                  : "block"
            }
          >
            <Textarea
              ref={onRegisterTextarea}
              id="student-assignment-essay"
              value={localValue}
              onFocus={onEssayFocus}
              onChange={handleChange}
              onBlur={handleBlur}
              rows={6}
              placeholder="在这里写出你的解题思路、推导过程或作业心得（支持 $y = kx + b$ 数学公式）..."
            />
          </div>

          <div
            data-testid="stem-live-preview-pane"
            className={
              stemEditorMode === "edit"
                ? mobileEditorTab === "preview"
                  ? "block md:hidden"
                  : "hidden"
                : stemEditorMode === "split"
                  ? mobileEditorTab === "edit"
                    ? "hidden md:block"
                    : "block"
                  : "block"
            }
          >
            {isPreviewVisible ? (
              <div className="min-h-[156px] rounded-sm border border-line-soft bg-paper-shade/30 p-3.5">
                <p className="mb-2 text-xs font-bold text-ink-muted">
                  实时公式与教具预览
                </p>
                {deferredValue.trim() ? (
                  <SubjectToolContentRenderer
                    content={deferredValue}
                    subject={assignmentSubject}
                    mode={canUseSubjectTools ? "interactive" : "readonly"}
                    onBlockStateChange={canUseSubjectTools ? handleBlockStateChange : undefined}
                    onRemoveBlock={canUseSubjectTools ? handleRemoveBlock : undefined}
                  />
                ) : (
                  <p className="text-xs leading-relaxed text-ink-muted">
                    在左侧输入文字或点击上方公式模板（例如 $y = kx + b$），这里将实时渲染数学公式与互动教具。
                  </p>
                )}
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div
          data-testid="submitted-answer-readonly-view"
          className="rounded-sm border border-line-soft bg-paper-shade/30 p-4"
        >
          {localValue.trim() ? (
            <SubjectToolContentRenderer
              content={localValue}
              subject={assignmentSubject}
              mode="readonly"
            />
          ) : (
            <p className="text-xs text-ink-muted">（未填写文本作答内容）</p>
          )}
        </div>
      )}
    </>
  );
});

export const StudentAssignmentsView = memo(function StudentAssignmentsView({
  assignments,
  assignmentsLoaded = true,
  userId,
  studentId,
  initialAssignmentId,
  onClearInitialAssignment,
  pendingEntityFocus,
  onClearEntityFocus,
  onRefreshHub,
  onNavigateMistakes,
  onLaunchTutor,
  onExamLockChange,
  onExamBannerVisibleChange,
}: StudentAssignmentsViewProps) {
  const { locale, tn } = useI18nNamespace("student");
  const effectiveUserId = userId ?? studentId ?? "anon";
  const { isSandbox, guardWrite } = useRoleSandboxWriteGuard("学生");
  const [filter, setFilter] = useState<StatusFilter>(() => {
    if (
      assignments.some(
        (a) => a.submissionStatus === "pending" || a.submissionStatus === "returned",
      )
    ) {
      return "pending";
    }
    if (assignments.some((a) => a.submissionStatus === "graded")) {
      return "graded";
    }
    if (assignments.some((a) => a.submissionStatus === "submitted")) {
      return "submitted";
    }
    return "pending";
  });
  const [localImportedCountMap, setLocalImportedCountMap] = useState<Record<string, number>>({});
  const [query, setQuery] = useState("");
  const [viewMode, setViewMode] = useState<"list" | "calendar">("list");
  const [activeId, setActiveId] = useState<string | null>(initialAssignmentId ?? null);

  const calendarItems = useMemo<CalendarAssignmentItem[]>(
    () =>
      assignments
        .filter((a) => Boolean(a.effectiveDueAt || a.dueAt))
        .map((a) => {
          const effectiveDue = a.effectiveDueAt || a.dueAt;
          const isCompleted = a.submissionStatus === "submitted" || a.submissionStatus === "graded";
          const statusLabelMap: Record<string, { zh: string; en: string }> = {
            pending: { zh: "待完成", en: "Pending" },
            returned: { zh: "退回订正", en: "Returned" },
            submitted: { zh: "已提交", en: "Submitted" },
            graded: { zh: "已批改", en: "Graded" },
          };
          const labels = statusLabelMap[a.submissionStatus] ?? { zh: a.submissionStatus, en: a.submissionStatus };
          return {
            id: a.id,
            titleZh: a.titleZh || a.titleEn,
            titleEn: a.titleEn,
            subject: a.className || "学科",
            classId: a.classId,
            className: a.className,
            dueAt: effectiveDue,
            status: a.submissionStatus,
            statusLabelZh: labels.zh,
            statusLabelEn: labels.en,
            isCompleted,
            isOverdue: Boolean(a.isOverdue && !isCompleted),
            scoreLabel:
              a.submissionStatus === "graded" && a.score != null
                ? `${a.score}/${a.maxScore}`
                : undefined,
          };
        }),
    [assignments],
  );

  // Exam / homework draft state
  const MAX_STUDENT_ATTACHMENTS = 20;
  const [hydratedAnswerText, setHydratedAnswerText] = useState("");
  const [hasEssayText, setHasEssayText] = useState(false);
  const latestAnswerTextRef = useRef("");
  const answerEditorHandleRef = useRef<AnswerEditorHandle | null>(null);
  const [quizAnswers, setQuizAnswers] = useState<Record<string, string>>({});
  const [attachmentKeys, setAttachmentKeys] = useState<string[]>([]);
  const attachmentKey = attachmentKeys[0] ?? null;
  const [uploadProgress, setUploadProgress] = useState<{
    completed: number;
    total: number;
    currentFileName: string;
  } | null>(null);
  const [failedUploads, setFailedUploads] = useState<
    Array<{ id: string; file: File; error: string }>
  >([]);
  const [rubricPreviewOpen, setRubricPreviewOpen] = useState(false);
  const activeQuestionIdRef = useRef<string | null>(null);
  const latestQuizAnswersRef = useRef<Record<string, string>>({});
  const subjectiveQuestionHandlesRef = useRef<Record<string, QuizSubjectiveQuestionHandle | null>>(
    {},
  );
  const hydrationSeqRef = useRef(0);
  const [hydrationKey, setHydrationKey] = useState<string>("init:0");
  const [draftStatus, setDraftStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [localDraftRecovered, setLocalDraftRecovered] = useState(false);
  const draftDirtyVersionRef = useRef(0);
  const scheduleAutosaveRef = useRef<() => void>(() => {});
  const clearAutosaveTimerRef = useRef<() => void>(() => {});
  const [stemBarOpen, setStemBarOpen] = useState(false);
  const [subjectToolsDrawerOpen, setSubjectToolsDrawerOpen] = useState(false);
  const subjectToolsDrawerMounted = useLazyOverlayMount(subjectToolsDrawerOpen);
  const [previewAttachmentKey, setPreviewAttachmentKey] = useState<string | null>(null);
  const [lastPreviewAttachmentKey, setLastPreviewAttachmentKey] = useState<string | null>(null);
  useEffect(() => {
    if (previewAttachmentKey) {
      setLastPreviewAttachmentKey(previewAttachmentKey);
    }
  }, [previewAttachmentKey]);
  const activePreviewAttachmentKey = previewAttachmentKey ?? lastPreviewAttachmentKey;
  const [showRevisionCompare, setShowRevisionCompare] = useState(true);
  const [submissionVersions, setSubmissionVersions] = useState<SubmissionVersionItem[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [selectedVersionId, setSelectedVersionId] = useState<string>("latest");
  const [submitConfirmOpen, setSubmitConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [importingMistakes, setImportingMistakes] = useState(false);

  // Timed quiz state (countdown ticks live inside ExamCountdownBadge leaf)
  const [startedQuizById, setStartedQuizById] = useState<Record<string, StartAssignmentResponse>>(
    {},
  );
  const [startingQuiz, setStartingQuiz] = useState(false);
  const [startQuizError, setStartQuizError] = useState<string | null>(null);
  const [quizTiming, setQuizTiming] = useState<{
    deadlineMs: number;
    clockOffsetMs: number;
  } | null>(null);
  const [tabSwitchWarnings, setTabSwitchWarnings] = useState(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const essayTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const questionTextareaRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const hydratedAssignmentIdRef = useRef<string | null>(null);
  const hydratedServerStampRef = useRef<string | null>(null);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSubmittedKeyRef = useRef<string | null>(null);
  const autoSubmitInFlightRef = useRef(false);
  const deepLinkedAssignmentIdRef = useRef<string | null>(initialAssignmentId ?? null);
  const missingAssignmentNotifiedRef = useRef<string | null>(null);

  useEffect(() => {
    if (initialAssignmentId) {
      deepLinkedAssignmentIdRef.current = initialAssignmentId;
      missingAssignmentNotifiedRef.current = null;
      setActiveId(initialAssignmentId);
      onClearInitialAssignment?.();
    }
  }, [initialAssignmentId, onClearInitialAssignment]);

  useEffect(() => {
    if (!pendingEntityFocus || pendingEntityFocus.tab !== "assignments") return;
    const targetId = pendingEntityFocus.assignmentId || pendingEntityFocus.entityId;
    if (targetId) {
      deepLinkedAssignmentIdRef.current = targetId;
      missingAssignmentNotifiedRef.current = null;
      setActiveId(targetId);
    }
    onClearEntityFocus?.();
  }, [pendingEntityFocus, onClearEntityFocus]);

  useEffect(() => {
    if (!assignmentsLoaded) return;
    const targetId = deepLinkedAssignmentIdRef.current;
    if (!targetId) return;
    const exists = assignments.some((item) => item.id === targetId);
    if (exists) {
      deepLinkedAssignmentIdRef.current = null;
      return;
    }
    deepLinkedAssignmentIdRef.current = null;
    setActiveId((prev) => (prev === targetId ? null : prev));
    if (typeof window !== "undefined") {
      const normalizedUrl = buildWorkspaceHashUrl(
        { role: "student", tab: "assignments" },
        window.location.pathname,
        window.location.search,
      );
      try {
        window.history.replaceState(null, "", normalizedUrl);
      } catch {
        // ignore
      }
    }
    if (missingAssignmentNotifiedRef.current !== targetId) {
      missingAssignmentNotifiedRef.current = targetId;
      toast.info(
        locale === "en"
          ? "Assignment not found. Returned to the assignments list."
          : "未找到对应作业，已返回作业列表",
      );
    }
  }, [activeId, assignments, assignmentsLoaded, locale]);

  useAgentWorkspaceRefresh(["assignments"], () => {
    onRefreshHub?.();
  });

  const activeAssignment = useMemo(
    () => assignments.find((a) => a.id === activeId) ?? null,
    [activeId, assignments],
  );

  const startedQuizSession = activeAssignment ? startedQuizById[activeAssignment.id] ?? null : null;
  const effectiveStartedAt = activeAssignment?.startedAt ?? startedQuizSession?.startedAt ?? null;
  const effectiveServerNow = startedQuizSession?.serverNow ?? activeAssignment?.serverNow ?? null;
  const effectiveTimeLimitMinutes =
    startedQuizSession?.timeLimitMinutes ?? activeAssignment?.timeLimitMinutes ?? null;

  const isEditable =
    activeAssignment !== null &&
    (activeAssignment.submissionStatus === "pending" ||
      activeAssignment.submissionStatus === "returned");

  const needsQuizStartGate = Boolean(
    activeAssignment &&
      activeAssignment.assignmentType === "quiz" &&
      activeAssignment.submissionStatus === "pending" &&
      !effectiveStartedAt,
  );

  const canEditAnswers = isEditable && !needsQuizStartGate;

  const activeAssignmentRef = useRef<StudentAssignmentDetail | null>(activeAssignment);
  activeAssignmentRef.current = activeAssignment;
  const assignmentSessionRef = useRef<number>(0);
  const uploadAbortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      assignmentSessionRef.current += 1;
      uploadAbortControllerRef.current?.abort();
      uploadAbortControllerRef.current = null;
    };
  }, []);

  const activeAssignmentId = activeAssignment?.id ?? null;
  const activeSubmissionStatus = activeAssignment?.submissionStatus ?? null;
  const activeServerDraftUpdatedAt = activeAssignment?.draftUpdatedAt ?? null;
  const activeSubmittedAt = activeAssignment?.submittedAt ?? null;
  const activeReturnedAt = activeAssignment?.returnedAt ?? null;
  const activeGradedAt = activeAssignment?.gradedAt ?? null;
  const activeServerStamp = activeAssignmentId
    ? `${activeSubmissionStatus ?? ""}|${activeServerDraftUpdatedAt ?? ""}|${activeSubmittedAt ?? ""}|${activeReturnedAt ?? ""}|${activeGradedAt ?? ""}`
    : null;

  // 隔离草稿水合生命周期：仅在切换作业 ID、或本地无脏修改且服务端版本/状态变更时才水合，避免后台刷新覆盖未保存编辑
  useEffect(() => {
    if (!activeAssignmentId) {
      assignmentSessionRef.current += 1;
      uploadAbortControllerRef.current?.abort();
      uploadAbortControllerRef.current = null;
      setUploading(false);
      setUploadProgress(null);
      hydratedAssignmentIdRef.current = null;
      hydratedServerStampRef.current = null;
      return;
    }
    const asg = activeAssignmentRef.current;
    if (!asg) return;

    const isNewAssignment = hydratedAssignmentIdRef.current !== activeAssignmentId;
    const serverChanged = hydratedServerStampRef.current !== activeServerStamp;

    if (!isNewAssignment && (!serverChanged || draftDirtyVersionRef.current > 0)) {
      return;
    }

    if (isNewAssignment) {
      assignmentSessionRef.current += 1;
      uploadAbortControllerRef.current?.abort();
      uploadAbortControllerRef.current = null;
      setUploading(false);
    }

    const cloud = asg.cloudDraft;
    let nextAnswerText = cloud?.answerText ?? asg.submissionContent ?? "";
    const nextQuizAnswers: Record<string, string> = {};
    for (const item of asg.quizAnswers ?? []) {
      nextQuizAnswers[item.questionId] = item.answer;
    }
    if (cloud?.quizAnswers) {
      Object.assign(nextQuizAnswers, cloud.quizAnswers);
    }
    let nextAttachmentKeys: string[];
    if (cloud) {
      if (Array.isArray(cloud.attachmentKeys)) {
        nextAttachmentKeys = normalizeDraftAttachmentKeys(cloud.attachmentKeys, cloud.attachmentKey);
      } else if (cloud.attachmentKey) {
        nextAttachmentKeys = normalizeDraftAttachmentKeys(undefined, cloud.attachmentKey);
      } else {
        nextAttachmentKeys = resolveSubmissionAttachmentKeys(
          asg.submissionAttachmentKeys,
          asg.submissionAttachmentKey,
        );
      }
    } else {
      nextAttachmentKeys = resolveSubmissionAttachmentKeys(
        asg.submissionAttachmentKeys,
        asg.submissionAttachmentKey,
      );
    }
    let recoveredFromLocal = false;

    const editableStatus =
      asg.submissionStatus === "pending" || asg.submissionStatus === "returned";
    if (isNewAssignment && editableStatus && !needsQuizStartGate && !isSandbox) {
      const localDraft = readStudentAssignmentDraft(effectiveUserId, asg.id);
      if (isLocalDraftNewerThanServer(localDraft, asg.draftUpdatedAt) && localDraft) {
        nextAnswerText = localDraft.data.answerText;
        for (const k of Object.keys(nextQuizAnswers)) {
          delete nextQuizAnswers[k];
        }
        Object.assign(nextQuizAnswers, localDraft.data.quizAnswers);
        nextAttachmentKeys = normalizeDraftAttachmentKeys(
          localDraft.data.attachmentKeys,
          localDraft.data.attachmentKey,
        );
        recoveredFromLocal = true;
      }
    }

    hydrationSeqRef.current += 1;
    setHydrationKey(`${activeAssignmentId}:${hydrationSeqRef.current}`);
    latestAnswerTextRef.current = nextAnswerText;
    latestQuizAnswersRef.current = { ...nextQuizAnswers };
    latestDraftRef.current.assignmentId = activeAssignmentId;
    latestDraftRef.current.answerText = nextAnswerText;
    latestDraftRef.current.quizAnswers = latestQuizAnswersRef.current;
    latestDraftRef.current.attachmentKeys = nextAttachmentKeys;
    latestAutoSubmitContextRef.current.answerText = nextAnswerText;
    latestAutoSubmitContextRef.current.quizAnswers = latestQuizAnswersRef.current;
    latestAutoSubmitContextRef.current.attachmentKeys = nextAttachmentKeys;

    setHydratedAnswerText(nextAnswerText);
    setHasEssayText(nextAnswerText.trim().length > 0);
    setQuizAnswers(nextQuizAnswers);
    setAttachmentKeys(nextAttachmentKeys);
    setDraftStatus("idle");
    setDraftSavedAt(asg.draftUpdatedAt ?? null);
    setLocalDraftRecovered(recoveredFromLocal);

    if (recoveredFromLocal) {
      draftDirtyVersionRef.current = 1;
      scheduleAutosaveRef.current();
      toast.info("已为你自动恢复上次未同步的本地草稿，正在续传云端");
    } else {
      draftDirtyVersionRef.current = 0;
      clearAutosaveTimerRef.current();
    }

    if (isNewAssignment) {
      const isStem = isStemAssignment(asg);
      const rubricCount = asg.rubric?.length ?? 0;
      const isPendingOrReturned =
        asg.submissionStatus === "pending" || asg.submissionStatus === "returned";
      const hasGradedRubricScores =
        asg.submissionStatus === "graded" && (asg.rubricScores?.length ?? 0) > 0;
      setRubricPreviewOpen(
        !hasGradedRubricScores && isPendingOrReturned && rubricCount > 0 && rubricCount <= 4,
      );
      setStemBarOpen(isStem);
      setShowRevisionCompare(asg.submissionStatus === "returned");
      setSelectedVersionId("latest");
      setSubmissionVersions([]);
      setSubjectToolsDrawerOpen(false);
      setPreviewAttachmentKey(null);
      setUploadProgress(null);
      setFailedUploads([]);
      setTabSwitchWarnings(0);
      setStartQuizError(null);
      activeQuestionIdRef.current = asg.questions?.[0]?.id ?? null;
    }

    hydratedAssignmentIdRef.current = activeAssignmentId;
    hydratedServerStampRef.current = activeServerStamp;
  }, [
    activeAssignmentId,
    activeServerStamp,
    effectiveUserId,
    isSandbox,
    needsQuizStartGate,
  ]);

  // 打回订正态按需加载提交历史版本，供学生回溯多轮订正
  const activeSubmissionId = activeAssignment?.submissionId ?? null;
  useEffect(() => {
    if (
      !activeAssignmentId ||
      activeSubmissionStatus !== "returned" ||
      !activeSubmissionId ||
      typeof listSubmissionVersions !== "function"
    ) {
      return;
    }
    let cancelled = false;
    setLoadingVersions(true);
    void listSubmissionVersions(activeSubmissionId)
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res?.versions) ? [...res.versions] : [];
        list.sort((a, b) => b.versionNumber - a.versionNumber);
        setSubmissionVersions(list);
      })
      .catch(() => {
        if (!cancelled) {
          setSubmissionVersions([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingVersions(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeAssignmentId, activeSubmissionId, activeSubmissionStatus]);

  // Compute stable deadline for timed quiz leaf component strictly from server startedAt
  useEffect(() => {
    if (
      activeAssignment &&
      activeAssignment.assignmentType === "quiz" &&
      effectiveTimeLimitMinutes &&
      canEditAnswers &&
      effectiveStartedAt
    ) {
      const nowMs = Date.now();
      const serverNowMs = effectiveServerNow
        ? new Date(effectiveServerNow).getTime()
        : Number.NaN;
      const clockOffsetMs = Number.isFinite(serverNowMs) ? serverNowMs - nowMs : 0;
      const parsedDeadlineMs = startedQuizSession?.deadlineAt
        ? new Date(startedQuizSession.deadlineAt).getTime()
        : Number.NaN;
      const parsedStartedMs = new Date(effectiveStartedAt).getTime();
      const deadlineMs = Number.isFinite(parsedDeadlineMs)
        ? parsedDeadlineMs
        : Number.isFinite(parsedStartedMs)
          ? parsedStartedMs + effectiveTimeLimitMinutes * 60 * 1000
          : Number.NaN;

      if (Number.isFinite(deadlineMs)) {
        setQuizTiming((prev) =>
          prev && prev.deadlineMs === deadlineMs && prev.clockOffsetMs === clockOffsetMs
            ? prev
            : { deadlineMs, clockOffsetMs },
        );
        return;
      }
    }
    setQuizTiming((prev) => (prev === null ? prev : null));
  }, [
    activeAssignment,
    canEditAnswers,
    effectiveServerNow,
    effectiveStartedAt,
    effectiveTimeLimitMinutes,
    startedQuizSession?.deadlineAt,
  ]);

  // 区分开考前准备态与正式开考防作弊锁态：未确认开考（无有效 startedAt）前不提前锁定为「限时测验进行中」
  const examBannerState = resolveTimedQuizBannerState({
    assignmentType: activeAssignment?.assignmentType,
    submissionStatus: activeAssignment?.submissionStatus,
    startedAt: effectiveStartedAt,
  });
  const isExamLocked = examBannerState === "active";
  const isExamBannerVisible = examBannerState !== "none";

  // 将当前选中作业与限时测验锁定状态同步到全局个人助手
  const assignmentAssistantContext = useMemo(
    () =>
      activeAssignment
        ? {
            sectionLabel: `作业 · ${activeAssignment.titleZh}`,
            classId: activeAssignment.classId || null,
            classNameLabel: activeAssignment.className,
            entities: [
              {
                type: "assignment" as const,
                id: activeAssignment.id,
                label: activeAssignment.titleZh,
                sublabel: activeAssignment.className,
              },
            ],
            contextSummary: `${activeAssignment.className} · 满分 ${activeAssignment.maxScore} 分`,
            isExamLocked,
          }
        : {
            sectionLabel: "活页作业",
            contextSummary: `当前共 ${assignments.length} 份作业，筛选「${
              filter === "pending"
                ? "待完成"
                : filter === "submitted"
                  ? "已提交"
                  : filter === "graded"
                    ? "已批改"
                    : filter === "overdue"
                      ? "已逾期"
                      : "全部"
            }」`,
            isExamLocked: false,
          },
    [activeAssignment, assignments.length, filter, isExamLocked],
  );
  useRegisterAssistantContext(assignmentAssistantContext, "view");

  useEffect(() => {
    onExamLockChange?.(isExamLocked);
  }, [isExamLocked, onExamLockChange]);

  useEffect(() => {
    onExamBannerVisibleChange?.(isExamBannerVisible);
    return () => {
      onExamBannerVisibleChange?.(false);
    };
  }, [isExamBannerVisible, onExamBannerVisibleChange]);

  // Latest submission snapshot for stable onExpire auto-submit callback
  const latestAutoSubmitContextRef = useRef({
    activeAssignment,
    effectiveUserId,
    answerText: latestAnswerTextRef.current,
    quizAnswers: latestQuizAnswersRef.current,
    attachmentKeys,
    isExamLocked,
    isSandbox,
    submitting,
    quizTiming,
    guardWrite,
    onRefreshHub,
  });

  useEffect(() => {
    latestAutoSubmitContextRef.current = {
      activeAssignment,
      effectiveUserId,
      answerText: latestAnswerTextRef.current,
      quizAnswers: latestQuizAnswersRef.current,
      attachmentKeys,
      isExamLocked,
      isSandbox,
      submitting,
      quizTiming,
      guardWrite,
      onRefreshHub,
    };
  }, [
    activeAssignment,
    attachmentKeys,
    effectiveUserId,
    guardWrite,
    isExamLocked,
    isSandbox,
    onRefreshHub,
    quizAnswers,
    quizTiming,
    submitting,
  ]);

  const handleExamExpire = useCallback(() => {
    const ctx = latestAutoSubmitContextRef.current;
    if (!ctx.activeAssignment || !ctx.isExamLocked || !ctx.quizTiming) return;
    const assignmentId = ctx.activeAssignment.id;
    const expiryKey = `${assignmentId}:${ctx.quizTiming.deadlineMs}`;
    if (
      autoSubmittedKeyRef.current === expiryKey ||
      autoSubmitInFlightRef.current ||
      ctx.submitting
    ) {
      return;
    }
    autoSubmittedKeyRef.current = expiryKey;
    if (ctx.isSandbox) {
      ctx.guardWrite("限时测验到期自动交卷");
      return;
    }
    autoSubmitInFlightRef.current = true;
    setSubmitConfirmOpen(false);
    setSubmitting(true);
    const formattedQuizAnswers = Object.entries(latestQuizAnswersRef.current).map(
      ([questionId, answer]) => ({
        questionId,
        answer,
      }),
    );
    void submitStudentAssignment(assignmentId, {
      content: latestAnswerTextRef.current.trim(),
      quizAnswers: formattedQuizAnswers.length > 0 ? formattedQuizAnswers : undefined,
      attachmentKey: ctx.attachmentKeys[0] ?? null,
      attachmentKeys: ctx.attachmentKeys,
    })
      .then(() => {
        clearStudentAssignmentDraft(ctx.effectiveUserId, assignmentId);
        draftDirtyVersionRef.current = 0;
        clearAutosaveTimerRef.current();
        toast.warning("限时测验时间已到，系统已自动为你交卷");
        ctx.onRefreshHub?.();
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "到期自动交卷失败，请手动提交重试");
      })
      .finally(() => {
        autoSubmitInFlightRef.current = false;
        setSubmitting(false);
      });
  }, []);

  // Anti-tab-switch awareness during active timed quiz (only after confirmed start)
  useEffect(() => {
    if (!isExamLocked || needsQuizStartGate || typeof document === "undefined") return;
    const handleVisibility = () => {
      if (document.hidden) {
        setTabSwitchWarnings((n) => n + 1);
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [isExamLocked, needsQuizStartGate]);

  const handleOpenAssignment = (asg: StudentAssignmentDetail) => {
    setStartQuizError(null);
    setActiveId(asg.id);
  };

  const handleStartQuiz = useCallback(async () => {
    if (!activeAssignment || startingQuiz) return;
    if (!guardWrite("开始限时测验")) return;
    setStartingQuiz(true);
    setStartQuizError(null);
    try {
      const res = await startStudentAssignment(activeAssignment.id);
      if (!res?.startedAt) {
        throw new Error("开考时间同步失败，请重试");
      }
      setStartedQuizById((prev) => ({
        ...prev,
        [activeAssignment.id]: res,
      }));
      toast.success("已同步开考时间，限时倒计时正式开始");
      onRefreshHub?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "开考失败，请检查网络后重试";
      setStartQuizError(msg);
      toast.error(msg);
    } finally {
      setStartingQuiz(false);
    }
  }, [activeAssignment, guardWrite, onRefreshHub, startingQuiz]);

  const latestDraftRef = useRef({
    assignmentId: activeAssignment?.id ?? null,
    effectiveUserId,
    answerText: latestAnswerTextRef.current,
    quizAnswers: latestQuizAnswersRef.current,
    attachmentKeys,
    canEditAnswers,
    isSandbox,
    submitting,
  });

  latestDraftRef.current = {
    assignmentId: activeAssignment?.id ?? null,
    effectiveUserId,
    answerText: latestAnswerTextRef.current,
    quizAnswers: latestQuizAnswersRef.current,
    attachmentKeys,
    canEditAnswers,
    isSandbox,
    submitting,
  };

  const clearAutosaveTimer = useCallback(() => {
    if (autosaveTimerRef.current !== null) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  }, []);

  const flushLocalDraftNow = useCallback(() => {
    const cur = latestDraftRef.current;
    if (
      !cur.assignmentId ||
      !cur.canEditAnswers ||
      cur.isSandbox ||
      cur.submitting ||
      autoSubmitInFlightRef.current ||
      draftDirtyVersionRef.current === 0
    ) {
      return;
    }
    writeStudentAssignmentDraft(cur.effectiveUserId, cur.assignmentId, {
      answerText: cur.answerText,
      quizAnswers: cur.quizAnswers,
      attachmentKey: cur.attachmentKeys[0] ?? null,
      attachmentKeys: cur.attachmentKeys,
    });
  }, []);

  const handleSaveDraft = useCallback(
    async (
      silent = false,
      override?: {
        answerText?: string;
        quizAnswers?: Record<string, string>;
        attachmentKey?: string | null;
        attachmentKeys?: string[];
      },
    ) => {
      const cur = latestDraftRef.current;
      if (!cur.assignmentId || !cur.canEditAnswers) return;
      if (cur.isSandbox) {
        if (!silent) guardWrite("保存作业草稿");
        return;
      }
      if (autoSubmitInFlightRef.current) return;
      const targetAssignmentId = cur.assignmentId;
      const targetUserId = cur.effectiveUserId;
      const sessionToken = assignmentSessionRef.current;
      const isStillActiveSession = () =>
        assignmentSessionRef.current === sessionToken &&
        latestDraftRef.current.assignmentId === targetAssignmentId;
      const resolvedAttachmentKeys =
        override && "attachmentKeys" in override
          ? normalizeDraftAttachmentKeys(override.attachmentKeys, override.attachmentKey)
          : override && "attachmentKey" in override
            ? normalizeDraftAttachmentKeys(undefined, override.attachmentKey)
            : cur.attachmentKeys;
      const payload = {
        answerText: override?.answerText ?? cur.answerText,
        quizAnswers: override?.quizAnswers ?? cur.quizAnswers,
        attachmentKey: resolvedAttachmentKeys[0] ?? null,
        attachmentKeys: resolvedAttachmentKeys,
        flaggedQuestionIds: [] as string[],
      };
      const saveVersion = draftDirtyVersionRef.current;
      setDraftStatus("saving");
      try {
        const res = await saveAssignmentDraft(targetAssignmentId, payload);
        if (!isStillActiveSession()) {
          return;
        }
        setDraftStatus("saved");
        setDraftSavedAt(res.draftUpdatedAt);
        setLocalDraftRecovered(false);
        if (draftDirtyVersionRef.current === saveVersion) {
          draftDirtyVersionRef.current = 0;
          clearAutosaveTimer();
          clearStudentAssignmentDraft(targetUserId, targetAssignmentId);
        }
        if (!silent) toast.success("草稿已自动同步到云端活页本");
      } catch (err) {
        writeStudentAssignmentDraft(targetUserId, targetAssignmentId, {
          answerText: payload.answerText,
          quizAnswers: payload.quizAnswers,
          attachmentKey: payload.attachmentKey,
          attachmentKeys: payload.attachmentKeys,
        });
        if (!isStillActiveSession()) {
          return;
        }
        setDraftStatus("idle");
        if (!silent) {
          toast.error(err instanceof Error ? err.message : "草稿保存失败，已暂存到本地防丢缓存");
        }
      }
    },
    [clearAutosaveTimer, guardWrite],
  );

  // 独立命令式自动保存调度器：避免逐键调用根组件 setDraftDirtyVersion 触发全树重渲染
  const scheduleAutosave = useCallback(() => {
    clearAutosaveTimer();
    const cur = latestDraftRef.current;
    if (
      !cur.assignmentId ||
      !cur.canEditAnswers ||
      cur.isSandbox ||
      cur.submitting ||
      autoSubmitInFlightRef.current ||
      draftDirtyVersionRef.current === 0
    ) {
      return;
    }
    flushLocalDraftNow();
    const timer = setTimeout(() => {
      autosaveTimerRef.current = null;
      void handleSaveDraft(true);
    }, DRAFT_AUTOSAVE_DEBOUNCE_MS);
    autosaveTimerRef.current = timer;
  }, [clearAutosaveTimer, flushLocalDraftNow, handleSaveDraft]);

  scheduleAutosaveRef.current = scheduleAutosave;
  clearAutosaveTimerRef.current = clearAutosaveTimer;

  const markDraftDirty = useCallback(() => {
    draftDirtyVersionRef.current += 1;
    scheduleAutosave();
  }, [scheduleAutosave]);

  const handleEssayDraftMirrorChange = useCallback(
    (value: string) => {
      latestAnswerTextRef.current = value;
      latestDraftRef.current.answerText = value;
      latestAutoSubmitContextRef.current.answerText = value;
      draftDirtyVersionRef.current += 1;
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const handleCommitEssayAnswer = useCallback((value: string) => {
    latestAnswerTextRef.current = value;
    latestDraftRef.current.answerText = value;
    latestAutoSubmitContextRef.current.answerText = value;
    const nextHasText = value.trim().length > 0;
    setHasEssayText((prev) => (prev === nextHasText ? prev : nextHasText));
  }, []);

  const handleEssayFocus = useCallback(() => {
    activeQuestionIdRef.current = null;
  }, []);

  const handleRegisterEssayTextarea = useCallback((el: HTMLTextAreaElement | null) => {
    essayTextareaRef.current = el;
  }, []);

  const handleRegisterEssayHandle = useCallback((handle: AnswerEditorHandle | null) => {
    answerEditorHandleRef.current = handle;
  }, []);

  const handleQuestionDraftMirrorChange = useCallback((questionId: string, value: string) => {
    const nextMap = { ...latestQuizAnswersRef.current, [questionId]: value };
    latestQuizAnswersRef.current = nextMap;
    latestDraftRef.current.quizAnswers = nextMap;
    latestAutoSubmitContextRef.current.quizAnswers = nextMap;
    draftDirtyVersionRef.current += 1;
  }, []);

  const handleCommitQuestionAnswer = useCallback(
    (questionId: string, value: string) => {
      const nextMap = { ...latestQuizAnswersRef.current, [questionId]: value };
      latestQuizAnswersRef.current = nextMap;
      latestDraftRef.current.quizAnswers = nextMap;
      latestAutoSubmitContextRef.current.quizAnswers = nextMap;
      setQuizAnswers((prev) =>
        prev[questionId] === value ? prev : { ...prev, [questionId]: value },
      );
      markDraftDirty();
    },
    [markDraftDirty],
  );

  const handleQuestionFocus = useCallback((questionId: string) => {
    activeQuestionIdRef.current = questionId;
  }, []);

  const handleRegisterQuestionTextarea = useCallback(
    (questionId: string, el: HTMLTextAreaElement | null) => {
      questionTextareaRefs.current[questionId] = el;
    },
    [],
  );

  const handleRegisterSubjectiveHandle = useCallback(
    (questionId: string, handle: QuizSubjectiveQuestionHandle | null) => {
      subjectiveQuestionHandlesRef.current[questionId] = handle;
    },
    [],
  );

  // 返回作业列表前即时落盘待保存草稿，防止 1.5s 防抖窗口内静默丢失
  const flushPendingDraft = useCallback(async () => {
    clearAutosaveTimer();
    const cur = latestDraftRef.current;
    if (
      !cur.assignmentId ||
      !cur.canEditAnswers ||
      cur.isSandbox ||
      cur.submitting ||
      autoSubmitInFlightRef.current ||
      draftDirtyVersionRef.current === 0
    ) {
      return;
    }
    flushLocalDraftNow();
    await handleSaveDraft(true);
  }, [clearAutosaveTimer, flushLocalDraftNow, handleSaveDraft]);

  const handleExitAssignment = useCallback(async () => {
    await flushPendingDraft();
    setActiveId(null);
  }, [flushPendingDraft]);

  // 切换作业、提交或卸载时清理防抖定时器并兜底本地容灾落盘
  useEffect(() => {
    return () => {
      clearAutosaveTimer();
      flushLocalDraftNow();
    };
  }, [
    activeAssignmentId,
    canEditAnswers,
    clearAutosaveTimer,
    flushLocalDraftNow,
    isSandbox,
    submitting,
  ]);

  // 页面隐藏、关闭或组件卸载时触发本地容灾落盘，并在有未同步修改时弹出 beforeunload 提醒
  useEffect(() => {
    if (!activeAssignmentId || !canEditAnswers || isSandbox || submitting) return;
    if (typeof window === "undefined") return;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (draftDirtyVersionRef.current > 0) {
        flushLocalDraftNow();
        event.preventDefault();
      }
    };
    const handlePageHide = () => {
      flushLocalDraftNow();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        flushLocalDraftNow();
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pagehide", handlePageHide);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    return () => {
      flushLocalDraftNow();
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pagehide", handlePageHide);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [activeAssignmentId, canEditAnswers, flushLocalDraftNow, isSandbox, submitting]);

  const insertSnippetAtCursor = useCallback(
    (snippet: string, selectPlaceholder?: string) => {
      if (!canEditAnswers) return;
      const targetQuestionId = activeQuestionIdRef.current;
      const isQuestionTarget = Boolean(targetQuestionId && activeAssignment?.questions?.length);
      const targetEl =
        isQuestionTarget && targetQuestionId
          ? questionTextareaRefs.current[targetQuestionId] ?? null
          : essayTextareaRef.current;

      const computeNext = (prev: string): { next: string; selStart: number; selEnd: number } => {
        const start =
          targetEl && typeof targetEl.selectionStart === "number"
            ? targetEl.selectionStart
            : prev.length;
        const end =
          targetEl && typeof targetEl.selectionEnd === "number"
            ? targetEl.selectionEnd
            : start;
        const next = `${prev.slice(0, start)}${snippet}${prev.slice(end)}`;
        if (selectPlaceholder) {
          const placeholderIdx = snippet.indexOf(selectPlaceholder);
          if (placeholderIdx >= 0) {
            return {
              next,
              selStart: start + placeholderIdx,
              selEnd: start + placeholderIdx + selectPlaceholder.length,
            };
          }
        }
        return {
          next,
          selStart: start + snippet.length,
          selEnd: start + snippet.length,
        };
      };

      let rangeToSelect: { start: number; end: number } | null = null;
      if (isQuestionTarget && targetQuestionId) {
        const prevVal = latestQuizAnswersRef.current[targetQuestionId] ?? "";
        const computed = computeNext(prevVal);
        rangeToSelect = { start: computed.selStart, end: computed.selEnd };
        const nextMap = { ...latestQuizAnswersRef.current, [targetQuestionId]: computed.next };
        latestQuizAnswersRef.current = nextMap;
        latestDraftRef.current.quizAnswers = nextMap;
        latestAutoSubmitContextRef.current.quizAnswers = nextMap;
        subjectiveQuestionHandlesRef.current[targetQuestionId]?.applyExternalValue(computed.next);
        setQuizAnswers((prev) =>
          prev[targetQuestionId] === computed.next
            ? prev
            : { ...prev, [targetQuestionId]: computed.next },
        );
      } else {
        const prevVal = latestAnswerTextRef.current;
        const computed = computeNext(prevVal);
        rangeToSelect = { start: computed.selStart, end: computed.selEnd };
        latestAnswerTextRef.current = computed.next;
        latestDraftRef.current.answerText = computed.next;
        latestAutoSubmitContextRef.current.answerText = computed.next;
        answerEditorHandleRef.current?.applyExternalValue(computed.next);
        const nextHasText = computed.next.trim().length > 0;
        setHasEssayText((prev) => (prev === nextHasText ? prev : nextHasText));
      }
      markDraftDirty();

      if (targetEl && rangeToSelect && typeof window !== "undefined") {
        const { start, end } = rangeToSelect as { start: number; end: number };
        const applySelection = () => {
          try {
            targetEl.focus();
            targetEl.setSelectionRange(start, end);
          } catch {
            // 忽略非 DOM 测试环境
          }
        };
        if (typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(applySelection);
        } else {
          applySelection();
        }
      }
    },
    [activeAssignment?.questions?.length, canEditAnswers, markDraftDirty],
  );

  const handleInsertSymbol = (symbol: string) => {
    insertSnippetAtCursor(symbol);
  };

  const handleInsertSubjectToolBlock = useCallback(
    (fencedBlock: string, toolName: string) => {
      if (!canEditAnswers || isExamLocked) return;
      const snippet = `\n\n${fencedBlock}\n\n`;
      insertSnippetAtCursor(snippet);
      toast.success(`已将「${toolName}」图形快照插入作答区`);
    },
    [canEditAnswers, insertSnippetAtCursor, isExamLocked],
  );

  const uploadFilesSequentially = useCallback(
    async (files: File[]) => {
      if (!activeAssignment || files.length === 0) return;
      const existingCount = latestDraftRef.current.attachmentKeys.length;
      const remainingSlots = Math.max(0, MAX_STUDENT_ATTACHMENTS - existingCount);
      if (remainingSlots <= 0) {
        toast.warning(`单次作业最多上传 ${MAX_STUDENT_ATTACHMENTS} 个附件`);
        return;
      }
      const batch = files.slice(0, remainingSlots);
      if (files.length > remainingSlots) {
        toast.warning(
          `单次作业最多上传 ${MAX_STUDENT_ATTACHMENTS} 个附件，已仅处理前 ${remainingSlots} 个文件`,
        );
      }

      const targetAssignmentId = activeAssignment.id;
      const targetUserId = latestDraftRef.current.effectiveUserId;
      const targetAnswerText = latestDraftRef.current.answerText;
      const targetQuizAnswers = { ...latestDraftRef.current.quizAnswers };
      const sessionToken = assignmentSessionRef.current;
      const isStillActiveSession = () =>
        assignmentSessionRef.current === sessionToken &&
        latestDraftRef.current.assignmentId === targetAssignmentId;

      uploadAbortControllerRef.current?.abort();
      const controller = new AbortController();
      uploadAbortControllerRef.current = controller;

      setUploading(true);
      let succeededCount = 0;
      let lastUploadedName = "";
      let workingKeys = [...latestDraftRef.current.attachmentKeys];
      const newFailures: Array<{ id: string; file: File; error: string }> = [];

      try {
        for (let i = 0; i < batch.length; i += 1) {
          if (controller.signal.aborted || !isStillActiveSession()) {
            break;
          }
          const file = batch[i];
          setUploadProgress({
            completed: i,
            total: batch.length,
            currentFileName: file.name,
          });
          try {
            const uploaded = await uploadStorageFile({
              file,
              category: "homework",
              scopeId: targetAssignmentId,
              signal: controller.signal,
            });
            const uploadedKey = uploaded.object.key;
            if (controller.signal.aborted || !isStillActiveSession()) {
              if (uploadedKey && !workingKeys.includes(uploadedKey)) {
                const nextTargetKeys = [...workingKeys, uploadedKey];
                writeStudentAssignmentDraft(targetUserId, targetAssignmentId, {
                  answerText: targetAnswerText,
                  quizAnswers: targetQuizAnswers,
                  attachmentKey: nextTargetKeys[0] ?? null,
                  attachmentKeys: nextTargetKeys,
                });
              }
              break;
            }
            if (uploadedKey && !workingKeys.includes(uploadedKey)) {
              workingKeys = [...workingKeys, uploadedKey];
              setAttachmentKeys(workingKeys);
              latestDraftRef.current.attachmentKeys = workingKeys;
            }
            succeededCount += 1;
            lastUploadedName = file.name;
          } catch (err) {
            if (isAbortLikeError(err) || controller.signal.aborted || !isStillActiveSession()) {
              break;
            }
            const msg = err instanceof Error ? err.message : "附件上传失败";
            newFailures.push({
              id: `${Date.now()}-${i}-${file.name}`,
              file,
              error: msg,
            });
          }
          if (controller.signal.aborted || !isStillActiveSession()) {
            break;
          }
          setUploadProgress({
            completed: i + 1,
            total: batch.length,
            currentFileName: file.name,
          });
        }

        if (controller.signal.aborted || !isStillActiveSession()) {
          return;
        }

        if (succeededCount > 0) {
          markDraftDirty();
          if (!isSandbox) {
            void handleSaveDraft(true, { attachmentKeys: workingKeys });
          }
          if (batch.length === 1 && newFailures.length === 0) {
            toast.success(`已上传附件：${lastUploadedName}`);
          } else {
            toast.success(`已成功上传 ${succeededCount} 个附件`);
          }
        }
        if (newFailures.length > 0) {
          setFailedUploads((prev) => [...prev, ...newFailures]);
          toast.error(
            newFailures.length === 1
              ? `${newFailures[0].file.name} 上传失败：${newFailures[0].error}`
              : `${newFailures.length} 个附件上传失败，已保留成功项，可单独重试`,
          );
        }
      } finally {
        if (uploadAbortControllerRef.current === controller) {
          uploadAbortControllerRef.current = null;
        }
        if (isStillActiveSession()) {
          setUploading(false);
          setUploadProgress(null);
        }
      }
    },
    [MAX_STUDENT_ATTACHMENTS, activeAssignment, handleSaveDraft, isSandbox, markDraftDirty],
  );

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0 || !activeAssignment) return;
    if (!guardWrite("上传答题拍照/附件")) return;
    try {
      await uploadFilesSequentially(files);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleRetryFailedUpload = useCallback(
    async (failedId: string) => {
      const target = failedUploads.find((item) => item.id === failedId);
      if (!target || !activeAssignment || uploading) return;
      if (!guardWrite("重试上传附件")) return;
      setFailedUploads((prev) => prev.filter((item) => item.id !== failedId));
      await uploadFilesSequentially([target.file]);
    },
    [activeAssignment, failedUploads, guardWrite, uploadFilesSequentially, uploading],
  );

  const handleDismissFailedUpload = useCallback((failedId: string) => {
    setFailedUploads((prev) => prev.filter((item) => item.id !== failedId));
  }, []);

  const handleMoveAttachment = useCallback(
    (index: number, direction: -1 | 1) => {
      if (!activeAssignment || !canEditAnswers) return;
      if (!guardWrite("调整作业附件顺序")) return;
      const targetIndex = index + direction;
      const currentKeys = latestDraftRef.current.attachmentKeys;
      if (
        index < 0 ||
        index >= currentKeys.length ||
        targetIndex < 0 ||
        targetIndex >= currentKeys.length
      ) {
        return;
      }
      const nextKeys = [...currentKeys];
      const [moved] = nextKeys.splice(index, 1);
      nextKeys.splice(targetIndex, 0, moved);
      setAttachmentKeys(nextKeys);
      latestDraftRef.current.attachmentKeys = nextKeys;
      markDraftDirty();
      if (!isSandbox) {
        void handleSaveDraft(true, { attachmentKeys: nextKeys });
      }
    },
    [activeAssignment, canEditAnswers, guardWrite, handleSaveDraft, isSandbox, markDraftDirty],
  );

  const handleDeleteAttachmentAt = useCallback(
    (index: number) => {
      if (!activeAssignment || !canEditAnswers) return;
      if (!guardWrite("删除作业附件")) return;
      const currentKeys = latestDraftRef.current.attachmentKeys;
      if (index < 0 || index >= currentKeys.length) return;
      const removedKey = currentKeys[index];
      const nextKeys = currentKeys.filter((_, idx) => idx !== index);
      setAttachmentKeys(nextKeys);
      if (previewAttachmentKey === removedKey) {
        setPreviewAttachmentKey(null);
      }
      latestDraftRef.current.attachmentKeys = nextKeys;
      markDraftDirty();
      if (!isSandbox) {
        void handleSaveDraft(true, { attachmentKeys: nextKeys });
      }
      toast.success(
        nextKeys.length === 0 ? "已移除当前附件，可重新拍照上传" : `已移除第 ${index + 1} 页附件`,
      );
    },
    [
      activeAssignment,
      canEditAnswers,
      guardWrite,
      handleSaveDraft,
      isSandbox,
      markDraftDirty,
      previewAttachmentKey,
    ],
  );

  const handleUnsubmit = useCallback(
    async (targetAssignmentId?: string) => {
      const idToUnsubmit = targetAssignmentId ?? activeAssignment?.id;
      if (!idToUnsubmit) return;
      if (!guardWrite("撤回已提交作业")) return;
      try {
        await unsubmitStudentAssignment(idToUnsubmit);
        toast.success("已撤回作业，可继续修改后重新提交");
        onRefreshHub?.();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "撤回提交失败");
      }
    },
    [activeAssignment?.id, guardWrite, onRefreshHub],
  );

  const handleConfirmSubmit = async () => {
    if (!activeAssignment || !canEditAnswers || submitting || autoSubmitInFlightRef.current) return;
    if (!guardWrite("提交作业")) {
      setSubmitConfirmOpen(false);
      return;
    }
    const submittedAssignmentId = activeAssignment.id;
    const allowUndoToast = !isExamLocked;
    setSubmitting(true);
    try {
      const formattedQuizAnswers = Object.entries(latestQuizAnswersRef.current).map(
        ([questionId, answer]) => ({
          questionId,
          answer,
        }),
      );
      await submitStudentAssignment(submittedAssignmentId, {
        content: latestAnswerTextRef.current.trim(),
        quizAnswers: formattedQuizAnswers.length > 0 ? formattedQuizAnswers : undefined,
        attachmentKey: attachmentKeys[0] ?? null,
        attachmentKeys,
      });
      clearStudentAssignmentDraft(effectiveUserId, submittedAssignmentId);
      draftDirtyVersionRef.current = 0;
      clearAutosaveTimer();
      setLocalDraftRecovered(false);
      toast.success("作业已成功提交，等待老师红笔批阅", {
        action: allowUndoToast
          ? {
              label: "撤回修改",
              onClick: () => void handleUnsubmit(submittedAssignmentId),
            }
          : undefined,
      });
      setSubmitConfirmOpen(false);
      onRefreshHub?.();
    } catch (err) {
      if (isOfflineQueuedError(err)) {
        setSubmitConfirmOpen(false);
        toast.info(err.message);
        return;
      }
      toast.error(err instanceof Error ? err.message : "提交作业失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleImportMistakes = async () => {
    if (!activeAssignment?.submissionId) return;
    if (!guardWrite("一键收录错题到错题本")) return;
    setImportingMistakes(true);
    try {
      const res = await importMistakeFromSubmission({
        submissionId: activeAssignment.submissionId,
        splitByQuestion: true,
      });
      if (res.createdCount > 0) {
        setLocalImportedCountMap((prev) => ({
          ...prev,
          [activeAssignment.id]: Math.max(
            prev[activeAssignment.id] ?? 0,
            (activeAssignment.importedMistakeCount ?? 0) + res.createdCount,
          ),
        }));
      }
      toast.success(
        res.alreadyImported
          ? "该次答卷错题已在错题本中"
          : `已成功收录 ${res.createdCount} 道错题到活页错题本`,
      );
      onRefreshHub?.();
      onNavigateMistakes?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "收录错题失败");
    } finally {
      setImportingMistakes(false);
    }
  };

  const tabCounts = useMemo(() => {
    let pending = 0;
    let overdue = 0;
    let submitted = 0;
    let graded = 0;
    for (const a of assignments) {
      if (a.submissionStatus === "pending" || a.submissionStatus === "returned") {
        pending += 1;
        if (a.isOverdue) overdue += 1;
      } else if (a.submissionStatus === "submitted") {
        submitted += 1;
      } else if (a.submissionStatus === "graded") {
        graded += 1;
      }
    }
    return { pending, overdue, submitted, graded };
  }, [assignments]);

  const filteredAssignments = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = assignments.filter((a) => {
      if (filter === "pending" && a.submissionStatus !== "pending" && a.submissionStatus !== "returned") {
        return false;
      }
      if (filter === "submitted" && a.submissionStatus !== "submitted") return false;
      if (filter === "graded" && a.submissionStatus !== "graded") return false;
      if (q) {
        const hay = `${a.titleZh} ${a.className} ${a.descriptionZh}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filter === "pending") {
      return [...list].sort((a, b) => {
        const overdueDiff = Number(Boolean(b.isOverdue)) - Number(Boolean(a.isOverdue));
        if (overdueDiff !== 0) return overdueDiff;
        const aTime = (a.effectiveDueAt || a.dueAt) ? Date.parse(a.effectiveDueAt || a.dueAt) : Number.MAX_SAFE_INTEGER;
        const bTime = (b.effectiveDueAt || b.dueAt) ? Date.parse(b.effectiveDueAt || b.dueAt) : Number.MAX_SAFE_INTEGER;
        return aTime - bTime;
      });
    }
    return list;
  }, [assignments, filter, query]);

  // =================== 专注单栏活页答题纸态 ===================
  if (activeAssignment) {
    const statusStamp = getAssignmentStatusStamp(activeAssignment, locale);
    const questions = activeAssignment.questions ?? [];
    const rubricItems = activeAssignment.rubric ?? [];
    const rubricTotalPoints = rubricItems.reduce(
      (sum, item) => sum + (Number.isFinite(item.maxPoints) ? item.maxPoints : 0),
      0,
    );
    const rubricScores = activeAssignment.rubricScores ?? [];
    const questionGrades = activeAssignment.questionGrades ?? [];
    const questionGradeMap: Record<string, QuestionGradeRecord> = {};
    for (const g of questionGrades) {
      questionGradeMap[g.questionId] = g;
    }
    const hasEssayOrAttachment = hasEssayText || attachmentKeys.length > 0;
    const answeredCount = questions.filter((q) => (quizAnswers[q.id] ?? "").trim().length > 0).length;
    const unansweredCount =
      questions.length > 0
        ? Math.max(0, questions.length - answeredCount)
        : hasEssayOrAttachment
          ? 0
          : 1;
    const progressPct =
      questions.length > 0
        ? Math.round((answeredCount / questions.length) * 100)
        : hasEssayOrAttachment
          ? 100
          : 0;
    const isReturned = activeAssignment.submissionStatus === "returned";
    const hasTeacherFeedbackBlock =
      activeAssignment.submissionStatus === "graded" ||
      (isReturned &&
        (Boolean(activeAssignment.feedback) ||
          Boolean(activeAssignment.voiceFeedbackKey) ||
          rubricScores.length > 0));
    const canUseSubjectTools = canEditAnswers && !isExamLocked;
    const assignmentSubject = activeAssignment.courseNameZh ?? activeAssignment.className;

    // 打回订正基线（默认对比上次提交原答案，支持切换历史版本）
    const selectedHistoryVersion =
      selectedVersionId !== "latest"
        ? submissionVersions.find((v) => v.id === selectedVersionId) ?? null
        : null;
    const baselineContent = selectedHistoryVersion
      ? selectedHistoryVersion.content
      : activeAssignment.submissionContent ?? "";
    const baselineAttachmentKey = selectedHistoryVersion
      ? selectedHistoryVersion.attachmentKey ?? null
      : activeAssignment.submissionAttachmentKey ?? null;
    const baselineQuizMap: Record<string, string> = {};
    for (const item of selectedHistoryVersion?.answers ?? activeAssignment.quizAnswers ?? []) {
      baselineQuizMap[item.questionId] = item.answer;
    }

    const renderAttachmentCard = (
      key: string,
      options: {
        editable: boolean;
        testIdPrefix: string;
        label?: string;
        pageIndex?: number;
        totalPages?: number;
        onDelete?: () => void;
        onMoveUp?: () => void;
        onMoveDown?: () => void;
      },
    ) => {
      const inlineUrl = safeBuildStorageUrl(key, "inline");
      const downloadUrl = safeBuildStorageUrl(key, "attachment");
      const displayName = getAttachmentDisplayName(key);
      const isImage = isImageAttachmentKey(key);
      const isPdf = isPdfAttachmentKey(key);
      const hasPageIndex = typeof options.pageIndex === "number";
      const pageNumber = hasPageIndex ? options.pageIndex! + 1 : null;
      const isFirstPage = hasPageIndex && options.pageIndex === 0;
      const isLastPage =
        hasPageIndex &&
        typeof options.totalPages === "number" &&
        options.pageIndex === options.totalPages - 1;
      const showReorderControls =
        options.editable && typeof options.totalPages === "number" && options.totalPages > 1;

      return (
        <div
          key={hasPageIndex ? `${key}-${options.pageIndex}` : key}
          data-testid={`${options.testIdPrefix}-card`}
          data-attachment-page={pageNumber ?? undefined}
          className="flex min-w-0 flex-wrap items-center gap-3 rounded-sm border border-line-soft bg-paper-shade/50 p-2.5"
        >
          {isImage ? (
            <button
              type="button"
              data-testid={`${options.testIdPrefix}-thumb`}
              aria-label={`放大预览图片：${displayName}`}
              onClick={() => setPreviewAttachmentKey(key)}
              className="relative size-14 shrink-0 overflow-hidden rounded-sm border border-line-soft bg-paper transition-[border-color,transform] hover:border-ink-you active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
              title="点击放大预览图片"
            >
              <img
                src={inlineUrl}
                alt={displayName}
                className="size-full object-cover"
              />
            </button>
          ) : (
            <span className="flex size-12 shrink-0 items-center justify-center rounded-sm border border-line-soft bg-paper text-ink-you">
              {isPdf ? <FileText className="size-5" /> : <Paperclip className="size-5" />}
            </span>
          )}

          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {pageNumber !== null ? (
                <Badge
                  variant="secondary"
                  className="tabular-nums"
                  data-testid={`student-attachment-page-badge-${options.pageIndex}`}
                >
                  第 {pageNumber} 页
                </Badge>
              ) : null}
              {options.label ? (
                <p className="text-xs font-bold text-ink-muted">{options.label}</p>
              ) : null}
            </div>
            <p className="truncate text-sm font-medium text-ink" title={displayName}>
              {displayName}
            </p>
            <p className="text-xs text-ink-muted">
              {isImage ? "手写拍照图片 · 点击可放大核对清晰度" : isPdf ? "PDF 附件" : "作业附件"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {showReorderControls ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 min-w-8 gap-1 px-2 text-xs"
                  disabled={isFirstPage}
                  aria-label={`将第 ${pageNumber} 页上移`}
                  data-testid={`student-attachment-move-up-${options.pageIndex}`}
                  onClick={options.onMoveUp}
                >
                  <ArrowUp className="size-3.5" />
                  <span>上移</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 min-w-8 gap-1 px-2 text-xs"
                  disabled={isLastPage}
                  aria-label={`将第 ${pageNumber} 页下移`}
                  data-testid={`student-attachment-move-down-${options.pageIndex}`}
                  onClick={options.onMoveDown}
                >
                  <ArrowDown className="size-3.5" />
                  <span>下移</span>
                </Button>
              </>
            ) : null}

            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 gap-1 px-2 text-xs"
              data-testid={`${options.testIdPrefix}-preview-btn`}
              onClick={() => setPreviewAttachmentKey(key)}
            >
              <Eye className="size-3.5" />
              <span>{isImage ? "预览" : "站内预览"}</span>
            </Button>

            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 gap-1 px-2 text-xs"
              asChild
            >
              <a
                href={downloadUrl}
                download={displayName}
                data-testid={`${options.testIdPrefix}-download-btn`}
              >
                <Download className="size-3.5" />
                <span>下载</span>
              </a>
            </Button>

            {options.editable ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 gap-1 px-2 text-xs text-red"
                data-testid={`${options.testIdPrefix}-delete-btn`}
                onClick={options.onDelete ?? (() => handleDeleteAttachmentAt(options.pageIndex ?? 0))}
              >
                <Trash2 className="size-3.5" />
                <span>删除</span>
              </Button>
            ) : null}
          </div>
        </div>
      );
    };

    return (
      <div className="flex flex-col gap-6" data-student-view="assignment-sheet">
        <div
          className="ll-desk-paper-tray flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
          data-testid="student-assignment-breadcrumb-tray"
        >
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink
                  href="#assignments"
                  data-testid="assignment-breadcrumb-back"
                  className="font-medium text-ink-you hover:underline"
                  onClick={(e) => {
                    e.preventDefault();
                    void handleExitAssignment();
                  }}
                >
                  {tn("assignments.breadcrumbHome", "我的作业本")}
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage className="font-medium text-ink">
                  {activeAssignment.titleZh}
                </BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>

          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="assignment-back-to-list-btn"
            onClick={() => void handleExitAssignment()}
          >
            <ArrowLeft className="size-4" />
            <span>{tn("assignments.backToList", "返回作业目录")}</span>
          </Button>
        </div>

        {/* 限时测验单一状态横幅（高对比度素纸容器，明确区分开考前准备态与正式开考进行中态） */}
        {examBannerState !== "none" ? (
          <Alert
            data-exam-lock="true"
            data-exam-phase={examBannerState}
            data-testid="assignment-exam-status-banner"
            className={
              examBannerState === "preparing"
                ? "border-amber-400/60 bg-paper text-ink shadow-sm dark:border-amber-600/60"
                : "border-red/45 bg-paper text-ink shadow-sm"
            }
          >
            <ShieldAlert
              className={`size-4 ${examBannerState === "preparing" ? "text-amber-700 dark:text-amber-400" : "text-red"}`}
            />
            <AlertTitle className="flex flex-wrap items-center gap-2 text-ink">
              {examBannerState === "preparing" ? (
                <>
                  <span>限时测验考前准备</span>
                  <Badge
                    variant="outline"
                    className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/80 dark:text-amber-200"
                  >
                    开考后将自动锁定 AI 助教与搜题
                  </Badge>
                </>
              ) : (
                <>
                  <span>限时测验进行中</span>
                  <Badge variant="destructive">防作弊锁已开启</Badge>
                </>
              )}
            </AlertTitle>
            <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
              <span>
                {examBannerState === "preparing"
                  ? "请先阅读下方测验说明并点击「确认开始测验」，开考后系统将同步服务端时间并正式启动倒计时。"
                  : `为保证测验公平与真实检测效果，交卷前已自动锁定全局个人 AI 助手与搜题功能，请独立完成作答。${
                      tabSwitchWarnings > 0
                        ? `（已检测到 ${tabSwitchWarnings} 次切屏提醒，请保持专注）`
                        : ""
                    }`}
              </span>
              {examBannerState === "active" && quizTiming !== null ? (
                <ExamCountdownBadge
                  deadlineMs={quizTiming.deadlineMs}
                  clockOffsetMs={quizTiming.clockOffsetMs}
                  onExpire={handleExamExpire}
                />
              ) : null}
            </AlertDescription>
          </Alert>
        ) : onLaunchTutor ? (
          <Paper
            stock="paper"
            rules="none"
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
          >
            <div className="space-y-0.5">
              <p className="text-xs font-medium text-ink">
                遇到卡壳题？可随时唤起「苏格拉底导学工作区」获取循序渐进的思路点拨
              </p>
              <p className="text-xs text-ink-muted">
                当前上下文：{activeAssignment.className} · {activeAssignment.titleZh}（{statusStamp.labelZh}）
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="gap-1.5"
              data-testid="assignment-launch-tutor-btn"
              onClick={() =>
                onLaunchTutor({
                  subject: activeAssignment.courseNameZh ?? activeAssignment.className,
                  knowledgePoint: activeAssignment.titleZh,
                  prompt: `我正在做作业《${activeAssignment.titleZh}》（${activeAssignment.className}，状态：${statusStamp.labelZh}），请用苏格拉底提问法帮我梳理审题与解题思路，不要直接给出完整答案。`,
                  sourceTab: "assignments",
                  sourceLabel: `活页作业 · ${activeAssignment.titleZh}`,
                  pageContext: `${activeAssignment.className} · 满分 ${activeAssignment.maxScore} 分 · ${statusStamp.labelZh}`,
                })
              }
            >
              <Sparkles className="size-3.5 text-ink-you" />
              向苏格拉底助教求助
            </Button>
          </Paper>
        ) : null}

        {/* 单栏素纸活页考卷纸（避免横线穿透题干、评分量规、分题卡片与互动教具画布） */}
        <Paper
          stock="paper"
          rules="none"
          fastener="clip"
          fastenerClassName="right-3 sm:right-4"
          seed={`exam-sheet-${activeAssignment.id}`}
          className="mx-auto w-full max-w-4xl space-y-6 p-6 sm:p-8"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 pr-10 sm:pr-12">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                <Badge variant="outline">{activeAssignment.className}</Badge>
                <Badge variant="secondary">
                  {activeAssignment.assignmentType === "quiz" ? "限时测验" : "日常作业"}
                </Badge>
                <span className="tabular-nums">满分 {activeAssignment.maxScore} 分</span>
                <span>·</span>
                <span className="flex items-center gap-1 tabular-nums">
                  <Clock className="size-3.5" />
                  截止 {formatShortMonthDayTime(activeAssignment.effectiveDueAt || activeAssignment.dueAt, "灵活安排")}
                </span>
                {activeAssignment.isExtended ? (
                  <Badge
                    variant="outline"
                    disableInk
                    data-testid={`student-assignment-extended-badge-${activeAssignment.id}`}
                    className="border-ink-you/50 bg-ink-you/10 px-1.5 py-0 text-xs text-ink-you"
                    title={
                      activeAssignment.originalDueAt
                        ? `原全班截止：${formatShortMonthDayTime(activeAssignment.originalDueAt)}${activeAssignment.extensionReason ? ` · 原因：${activeAssignment.extensionReason}` : ""}`
                        : activeAssignment.extensionReason || "老师已为您延长截止时间"
                    }
                  >
                    老师已延期
                  </Badge>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-hand text-2xl font-bold text-ink">
                  {activeAssignment.titleZh}
                </h2>
                <ReadAloudButton
                  text={[
                    activeAssignment.titleZh,
                    stripSubjectToolBlocksForSpeech(activeAssignment.descriptionZh),
                  ]
                    .filter(Boolean)
                    .join("。")}
                  label="朗读题干"
                  testId="student-assignment-prompt-tts"
                />
              </div>
              {activeAssignment.descriptionZh ? (
                <SubjectToolContentRenderer
                  content={activeAssignment.descriptionZh}
                  subject={activeAssignment.className}
                  mode={isEditable ? "interactive" : "readonly"}
                />
              ) : null}
            </div>

            <Stamp
              text={statusStamp.text}
              shape="round"
              ink={statusStamp.ink}
              size={66}
              tilt={-6}
              seed={`asg-status-stamp-${activeAssignment.id}`}
            />
          </div>

          {/* 交卷前评分量规卡片（只读可折叠，限时测验开考门禁前可见且不触发计时） */}
          {rubricItems.length > 0 ? (
            <Paper
              stock="paper"
              seed={`student-rubric-${activeAssignment.id}`}
              data-testid="student-rubric-preview-card"
              className="space-y-3 border border-line-soft bg-paper-shade/30 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-hand text-base font-bold text-ink">评分量规与给分标准</h3>
                  <Badge variant="secondary" className="tabular-nums">
                    {rubricItems.length} 个维度
                  </Badge>
                  <Badge variant="outline" className="tabular-nums">
                    共 {rubricTotalPoints} 分
                  </Badge>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-expanded={rubricPreviewOpen}
                  data-testid="student-rubric-toggle-btn"
                  onClick={() => setRubricPreviewOpen((prev) => !prev)}
                >
                  {rubricPreviewOpen ? (
                    <>
                      <ChevronUp className="size-4" />
                      <span>收起量规</span>
                    </>
                  ) : (
                    <>
                      <ChevronDown className="size-4" />
                      <span>展开量规</span>
                    </>
                  )}
                </Button>
              </div>

              {rubricPreviewOpen ? (
                <div className="space-y-2.5" data-testid="student-rubric-preview-list">
                  {rubricItems.map((item, idx) => {
                    const desc = item.description?.trim() ?? "";
                    const levels = Array.isArray(item.levels) ? item.levels : [];
                    return (
                      <div
                        key={`${item.criterion}-${idx}`}
                        data-testid={`student-rubric-item-${idx}`}
                        className="space-y-2 rounded-sm border border-line-soft bg-paper p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-ink">{item.criterion}</span>
                          <Badge variant="outline" className="tabular-nums">
                            满分 {item.maxPoints} 分
                          </Badge>
                        </div>
                        {desc ? (
                          <p className="text-xs leading-relaxed text-ink-soft">{desc}</p>
                        ) : null}
                        {levels.length > 0 ? (
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                            {levels.map((lv, lvIdx) => {
                              const lvDesc = lv.description?.trim() ?? "";
                              return (
                                <div
                                  key={`${lv.label}-${lvIdx}`}
                                  className="space-y-1 rounded-sm border border-line-soft bg-paper-shade/40 p-2.5"
                                >
                                  <div className="flex items-center justify-between gap-2 text-xs">
                                    <span className="font-semibold text-ink">{lv.label}</span>
                                    <span className="tabular-nums font-medium text-ink-you">
                                      {lv.points} 分
                                    </span>
                                  </div>
                                  {lvDesc ? (
                                    <p className="text-xs leading-relaxed text-ink-muted">
                                      {lvDesc}
                                    </p>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </Paper>
          ) : null}

          {/* 作答进度与自动草稿指示 */}
          {canEditAnswers ? (
            <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                <div className="flex flex-wrap items-center gap-2">
                  <span data-testid="assignment-progress-label">作答完成度：{progressPct}%</span>
                  {localDraftRecovered ? (
                    <Badge variant="secondary" data-testid="local-draft-recovered-badge">
                      已从本地防丢缓存恢复
                    </Badge>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <span>
                    {draftStatus === "saving"
                      ? "正在同步草稿..."
                      : draftSavedAt
                        ? `草稿已保存 (${formatShortMonthDayTime(draftSavedAt, "灵活安排")})`
                        : "支持云端与本地双保险草稿"}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => void handleSaveDraft(false)}
                    disabled={draftStatus === "saving"}
                  >
                    <Save className="size-3.5" />
                    <span>暂存草稿</span>
                  </Button>
                </div>
              </div>
              <Progress value={progressPct} />
            </div>
          ) : null}

          {/* 老师退回订正提示 */}
          {isReturned && activeAssignment.returnReason ? (
            <StickyNote color="pink" seed="returned-note" tilt={false} data-testid="returned-reason-note">
              <StickyNoteTitle className="text-sm font-bold">老师退回订正说明</StickyNoteTitle>
              <StickyNoteContent className="text-sm">
                <RichMarkdownMath content={activeAssignment.returnReason} />
              </StickyNoteContent>
            </StickyNote>
          ) : null}

          {/* 批改评语便签、语音反馈与量规得分（已批改与打回订正态均展示教师反馈；一键收录错题仅在已批改态展示） */}
          {hasTeacherFeedbackBlock ? (
            <div className="space-y-4" data-testid="teacher-feedback-section">
              {activeAssignment.submissionStatus === "graded" ||
              activeAssignment.feedback ||
              activeAssignment.voiceFeedbackKey ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
                  <div
                    className={
                      activeAssignment.submissionStatus === "graded"
                        ? "md:col-span-7"
                        : "md:col-span-12"
                    }
                  >
                    <StickyNote
                      color="yellow"
                      seed={`feedback-${activeAssignment.id}`}
                      tilt={false}
                      data-testid="teacher-feedback-sticky-note"
                    >
                      <StickyNoteTitle className="flex flex-wrap items-center justify-between gap-2 text-base font-bold">
                        <span>老师红笔评语便签</span>
                        <ReadAloudButton
                          text={
                            activeAssignment.feedback ||
                            "整体书写工整，解题逻辑清晰，继续保持！"
                          }
                          label="朗读评语"
                          testId="student-assignment-feedback-tts"
                        />
                      </StickyNoteTitle>
                      <StickyNoteContent className="space-y-3 text-sm leading-relaxed">
                        <RichMarkdownMath
                          content={
                            activeAssignment.feedback ||
                            "整体书写工整，解题逻辑清晰，继续保持！"
                          }
                        />
                        {activeAssignment.voiceFeedbackKey ? (
                          <VoiceAudioBubble
                            src={safeBuildStorageUrl(
                              activeAssignment.voiceFeedbackKey,
                              "inline",
                            )}
                            durationSec={activeAssignment.voiceFeedbackDurationSec}
                            label="老师语音评语"
                            testId="student-assignment-voice-feedback"
                          />
                        ) : null}
                      </StickyNoteContent>
                      <StickyNoteFooter className="text-xs text-ink-muted">
                        {activeAssignment.gradedAt
                          ? `批改时间：${formatShortMonthDayTime(activeAssignment.gradedAt, "灵活安排")}`
                          : activeAssignment.returnedAt
                            ? `退回时间：${formatShortMonthDayTime(activeAssignment.returnedAt, "灵活安排")}`
                            : "教师批改反馈"}
                      </StickyNoteFooter>
                    </StickyNote>
                  </div>
                  {activeAssignment.submissionStatus === "graded" ? (
                    <div className="flex flex-col justify-between gap-3 md:col-span-5">
                      {(() => {
                        const autoImportedCount = Math.max(
                          activeAssignment.importedMistakeCount ?? 0,
                          localImportedCountMap[activeAssignment.id] ?? 0,
                        );
                        const isFullScore =
                          activeAssignment.score !== null &&
                          activeAssignment.maxScore > 0 &&
                          activeAssignment.score >= activeAssignment.maxScore;

                        if (autoImportedCount > 0) {
                          return (
                            <Paper
                              stock="index-card"
                              rules="none"
                              seed="graded-actions"
                              className="space-y-3 p-4"
                              data-testid="graded-auto-ingested-card"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="font-hand text-base font-bold text-ink">
                                  已自动收录 {autoImportedCount} 道失分题
                                </p>
                                <Badge variant="secondary" className="text-xs">
                                  自动入队
                                </Badge>
                              </div>
                              <p className="text-xs leading-relaxed text-ink-muted">
                                老师发布批改后，系统已将本次答卷中的 {autoImportedCount} 道失分题幂等加入活页错题本待复盘队列。
                              </p>
                              <div className="flex flex-wrap items-center gap-2">
                                <Button
                                  type="button"
                                  size="sm"
                                  data-testid="go-review-mistakes-btn"
                                  onClick={() => onNavigateMistakes?.()}
                                >
                                  <BookMarked className="size-4" />
                                  <span>前往错题本复习</span>
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  data-testid="manual-import-mistakes-btn"
                                  onClick={() => void handleImportMistakes()}
                                  disabled={importingMistakes || !activeAssignment.submissionId}
                                >
                                  <span>{importingMistakes ? "补录中..." : "手动补录"}</span>
                                </Button>
                              </div>
                            </Paper>
                          );
                        }

                        return (
                          <Paper
                            stock="index-card"
                            rules="none"
                            seed="graded-actions"
                            className="space-y-3 p-4"
                            data-testid="graded-manual-ingest-card"
                          >
                            <p className="font-hand text-base font-bold text-ink">考后复盘收录</p>
                            <p className="text-xs leading-relaxed text-ink-muted">
                              {isFullScore
                                ? "本次答卷已获满分，无需自动收录失分题；如需收藏典型好题，仍可手动收录。"
                                : "把本次答卷中的薄弱题一键收入活页错题本，系统将自动安排科学间隔复习。"}
                            </p>
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                type="button"
                                size="sm"
                                data-testid="manual-import-mistakes-btn"
                                onClick={() => void handleImportMistakes()}
                                disabled={importingMistakes || !activeAssignment.submissionId}
                              >
                                <BookMarked className="size-4" />
                                <span>{importingMistakes ? "收录中..." : "手动收录错题"}</span>
                              </Button>
                              {onNavigateMistakes ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => onNavigateMistakes()}
                                >
                                  <span>查看错题本</span>
                                </Button>
                              ) : null}
                            </div>
                          </Paper>
                        );
                      })()}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {!activeAssignment.gradePendingRelease && activeAssignment.annotatedAttachmentKey ? (
                <StudentAnnotatedPhotoComparison
                  annotatedAttachmentKey={activeAssignment.annotatedAttachmentKey}
                  originalAttachmentKeys={resolveSubmissionAttachmentKeys(
                    activeAssignment.submissionAttachmentKeys,
                    activeAssignment.submissionAttachmentKey,
                  )}
                  gradePendingRelease={Boolean(activeAssignment.gradePendingRelease)}
                />
              ) : null}

              {rubricScores.length > 0 ? (
                <div className="space-y-2" data-testid="teacher-rubric-scores-table">
                  <h3 className="font-hand text-base font-bold text-ink">评分量规逐项得分</h3>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>评分维度</TableHead>
                        <TableHead>得分</TableHead>
                        <TableHead>点评</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rubricScores.map((r, idx) => (
                        <TableRow key={`${r.criterion}-${idx}`}>
                          <TableCell className="font-bold">{r.criterion}</TableCell>
                          <TableCell>
                            {r.score} / {r.maxPoints}
                          </TableCell>
                          <TableCell className="text-ink-soft">
                            {r.selectedLevelLabel || "达标"}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 作业公开答疑与提交私密评论流（对标 Google Classroom 双通道答疑） */}
          <div
            className="grid grid-cols-1 gap-4 lg:grid-cols-2"
            data-testid="student-assignment-comments-section"
          >
            <ClassCommentThread
              key={`assignment-${activeAssignment.id}`}
              targetType="assignment"
              targetId={activeAssignment.id}
              variant="student"
              title="作业公开答疑"
              subtitle="题干有疑问？发在这里，老师解答后全班同学都能参考。"
              defaultExpanded={false}
              initialAllowComments={activeAssignment.allowComments ?? true}
              guardWrite={guardWrite}
              testIdPrefix="student-asg-public-comments"
            />
            {canOpenStudentPrivateComments(activeAssignment) && activeAssignment.submissionId ? (
              <ClassCommentThread
                key={`submission-${activeAssignment.submissionId}`}
                targetType="submission"
                targetId={activeAssignment.submissionId}
                variant="student"
                title="提交私密评论"
                subtitle="仅你与任课老师可见，适合就评分细则或评语进行多轮沟通。"
                defaultExpanded={activeAssignment.submissionStatus === "graded"}
                guardWrite={guardWrite}
                testIdPrefix="student-asg-private-comments"
              />
            ) : (
              <Paper
                stock="slip"
                seed={`priv-hint-${activeAssignment.id}`}
                data-testid="student-asg-private-comments-locked"
                className="flex flex-col justify-center gap-1.5 p-4"
              >
                <div className="flex items-center gap-2 font-hand text-base font-bold text-ink">
                  <Lock className="size-4 text-ink-you" />
                  <span>提交私密评论</span>
                </div>
                <p className="text-xs leading-relaxed text-ink-muted">
                  提交本次作业后即可开启与任课老师的一对一私密评论流，其他同学不可见。
                </p>
              </Paper>
            )}
          </div>

          <Separator />

          {/* 限时测验开考前确认门禁 */}
          {needsQuizStartGate ? (
            <Paper
              stock="index-card"
              rules="none"
              seed={`quiz-start-gate-${activeAssignment.id}`}
              data-testid="quiz-start-gate-card"
              className="space-y-4 p-5 sm:p-6"
            >
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Lock className="size-4 text-red" />
                  <h3 className="font-hand text-xl font-bold text-ink">限时测验开考前确认</h3>
                  {effectiveTimeLimitMinutes ? (
                    <Badge variant="destructive">限时 {effectiveTimeLimitMinutes} 分钟</Badge>
                  ) : null}
                </div>
                <p className="text-sm leading-relaxed text-ink-soft">
                  {formatQuizStartGateSummary(questions.length, activeAssignment.maxScore)}点击下方「确认开始测验」后，系统将向服务端登记正式开考时间并启动倒计时，答题期间将保持防作弊锁定，时间截止后自动交卷。
                </p>
              </div>

              {startQuizError ? (
                <Alert variant="destructive" data-testid="start-quiz-error-alert">
                  <AlertCircle className="size-4" />
                  <AlertTitle>无法开始测验</AlertTitle>
                  <AlertDescription className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>{startQuizError}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={startingQuiz}
                      data-testid="retry-start-quiz-btn"
                      onClick={() => void handleStartQuiz()}
                    >
                      <RotateCcw className="size-3.5" />
                      <span>重试开考</span>
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <p className="text-xs text-ink-muted">
                  未确认开考前不会消耗测验时长，也无法保存草稿或交卷。
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setActiveId(null)}
                  >
                    暂不开考
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={startingQuiz}
                    data-testid="confirm-start-quiz-btn"
                    onClick={() => void handleStartQuiz()}
                  >
                    <Play className="size-4" />
                    <span>{startingQuiz ? "正在同步开考..." : "确认开始测验"}</span>
                  </Button>
                </div>
              </div>
            </Paper>
          ) : null}

          {/* 打回订正「对照上次提交」控制条与历史版本选择器 */}
          {isReturned && !needsQuizStartGate ? (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-line-soft bg-paper-shade/40 px-3.5 py-2.5"
              data-testid="revision-compare-bar"
            >
              <div className="flex flex-wrap items-center gap-2">
                <Columns2 className="size-4 text-ink-you" />
                <span className="text-xs font-bold text-ink">
                  订正对照模式（上次提交原答案 vs 本次订正）
                </span>
                {activeAssignment.revisionCount ? (
                  <Badge variant="outline" className="text-xs">
                    第 {activeAssignment.revisionCount} 轮订正
                  </Badge>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {submissionVersions.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <History className="size-3.5 text-ink-muted" />
                    <Button
                      type="button"
                      size="sm"
                      variant={selectedVersionId === "latest" ? "secondary" : "ghost"}
                      className="h-7 px-2 text-xs"
                      data-testid="revision-version-latest-btn"
                      onClick={() => setSelectedVersionId("latest")}
                    >
                      上次退回版
                    </Button>
                    {submissionVersions.slice(0, 4).map((ver) => (
                      <Button
                        key={ver.id}
                        type="button"
                        size="sm"
                        variant={selectedVersionId === ver.id ? "secondary" : "ghost"}
                        className="h-7 px-2 text-xs"
                        data-testid={`revision-version-btn-${ver.versionNumber}`}
                        onClick={() => setSelectedVersionId(ver.id)}
                      >
                        v{ver.versionNumber} · {formatVersionTriggerLabel(ver.triggerEvent)}
                      </Button>
                    ))}
                  </div>
                ) : loadingVersions ? (
                  <span className="text-xs text-ink-muted">正在加载历史版本...</span>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant={showRevisionCompare ? "secondary" : "outline"}
                  className="h-7 gap-1 px-2.5 text-xs"
                  data-testid="revision-compare-toggle"
                  aria-pressed={showRevisionCompare}
                  onClick={() => setShowRevisionCompare((v) => !v)}
                >
                  <Columns2 className="size-3.5" />
                  <span>{showRevisionCompare ? "收起原答案对照" : "对照上次提交"}</span>
                </Button>
              </div>
            </div>
          ) : null}

          {/* STEM 理科作答工作室工具栏（理科默认展开，非理科默认收起） */}
          {canEditAnswers ? (
            <div
              className="space-y-2.5 rounded-sm border border-line-soft bg-paper-shade/30 p-3"
              data-testid="stem-toolbar-section"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-ink-muted">
                  STEM 理科公式与教具工作室（点击在光标处插入）
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  {canUseSubjectTools ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1 px-2.5 text-xs"
                      data-testid="student-open-subject-tools-btn"
                      onClick={() => setSubjectToolsDrawerOpen(true)}
                    >
                      <Wrench className="size-3.5 text-ink-you" />
                      <span>学科教具</span>
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-ink-muted"
                    aria-expanded={stemBarOpen}
                    data-testid="stem-toolbar-toggle"
                    onClick={() => setStemBarOpen((open) => !open)}
                  >
                    <span>{stemBarOpen ? "收起公式栏" : "展开公式栏"}</span>
                    {stemBarOpen ? (
                      <ChevronUp className="size-3.5" />
                    ) : (
                      <ChevronDown className="size-3.5" />
                    )}
                  </Button>
                </div>
              </div>

              {stemBarOpen ? (
                <div className="space-y-2.5" data-testid="stem-symbols-panel">
                  {/* 常用 LaTeX 模板分组 */}
                  <div className="space-y-1">
                    <span className="text-xs text-ink-muted">常用公式模板：</span>
                    <div
                      className="flex flex-wrap gap-1.5"
                      data-testid="stem-latex-templates-panel"
                    >
                      {STEM_LATEX_TEMPLATES.map((tpl) => (
                        <Button
                          key={tpl.id}
                          type="button"
                          size="sm"
                          variant="secondary"
                          className="h-7 px-2.5 text-xs"
                          data-testid={`stem-latex-tpl-${tpl.id}`}
                          onClick={() => insertSnippetAtCursor(tpl.snippet, tpl.selectPlaceholder)}
                        >
                          {tpl.label}
                        </Button>
                      ))}
                    </div>
                  </div>

                  {/* 17 个常用数理符号 */}
                  <div className="space-y-1">
                    <span className="text-xs text-ink-muted">快捷数理符号：</span>
                    <div className="flex flex-wrap gap-1.5">
                      {STEM_SYMBOLS.map((sym) => (
                        <Button
                          key={sym}
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 min-w-8 px-2 font-mono text-xs"
                          onClick={() => handleInsertSymbol(sym)}
                        >
                          {sym}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 题目列表与作答区（未开考门禁态隐藏作答输入与交卷入口） */}
          {!needsQuizStartGate && questions.length > 0 ? (
            <div className="space-y-5">
              {questions.map((q, idx) => (
                <QuizQuestionCard
                  key={q.id}
                  question={q}
                  index={idx}
                  answer={quizAnswers[q.id] ?? ""}
                  prevAnswer={baselineQuizMap[q.id] ?? ""}
                  prevSupplementaryContent={baselineContent}
                  hasSupplementaryContent={hasEssayOrAttachment}
                  isReturned={isReturned}
                  showRevisionCompare={showRevisionCompare}
                  canEditAnswers={canEditAnswers}
                  canUseSubjectTools={canUseSubjectTools}
                  stemBarOpen={stemBarOpen}
                  assignmentSubject={assignmentSubject}
                  grade={questionGradeMap[q.id]}
                  hydrationKey={hydrationKey}
                  onDraftMirrorChange={handleQuestionDraftMirrorChange}
                  onCommitAnswer={handleCommitQuestionAnswer}
                  onQuestionFocus={handleQuestionFocus}
                  onRegisterTextarea={handleRegisterQuestionTextarea}
                  onRegisterSubjectiveHandle={handleRegisterSubjectiveHandle}
                />
              ))}
            </div>
          ) : null}

          {/* 综合主观作答区（支持理科分栏实时公式预览 + 打回订正新旧并排对照 + 附件管理） */}
          {!needsQuizStartGate ? (
            <div className="space-y-3">
              <AnswerEditorPane
                assignmentId={activeAssignment.id}
                initialAnswer={hydratedAnswerText}
                hydrationKey={hydrationKey}
                defaultStemEditorMode={isStemAssignment(activeAssignment) ? "split" : "edit"}
                hasQuestions={questions.length > 0}
                isReturned={isReturned}
                showRevisionCompare={showRevisionCompare}
                baselineContent={baselineContent}
                canEditAnswers={canEditAnswers}
                canUseSubjectTools={canUseSubjectTools}
                assignmentSubject={assignmentSubject}
                revisionLeftPane={
                  isReturned && showRevisionCompare ? (
                    <Paper
                      stock="slip"
                      seed={`revision-prev-${activeAssignment.id}`}
                      className="space-y-3 p-4"
                      data-testid="revision-previous-submission"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-2">
                        <span className="font-hand text-sm font-bold text-ink">
                          {selectedHistoryVersion
                            ? `历史版本 v${selectedHistoryVersion.versionNumber}（${formatVersionTriggerLabel(selectedHistoryVersion.triggerEvent)}）`
                            : "上次提交原答案"}
                        </span>
                        <Badge variant="outline" className="text-xs">
                          只读对照
                        </Badge>
                      </div>
                      {baselineContent.trim() ? (
                        <SubjectToolContentRenderer
                          content={baselineContent}
                          subject={assignmentSubject}
                          mode="readonly"
                        />
                      ) : (
                        <p className="text-xs text-ink-muted">（上次提交未填写文本答案）</p>
                      )}
                      {baselineAttachmentKey ? (
                        <div className="pt-1">
                          {renderAttachmentCard(baselineAttachmentKey, {
                            editable: false,
                            testIdPrefix: "revision-prev-attachment",
                            label: "上次提交附件",
                          })}
                        </div>
                      ) : null}
                    </Paper>
                  ) : null
                }
                onDraftMirrorChange={handleEssayDraftMirrorChange}
                onCommitAnswer={handleCommitEssayAnswer}
                onEssayFocus={handleEssayFocus}
                onRegisterTextarea={handleRegisterEssayTextarea}
                onRegisterHandle={handleRegisterEssayHandle}
              />

              {/* 交互式多页附件队列（缩略图/灯箱预览、调序、下载与单张删除）与多页原卷浏览 */}
              {!canEditAnswers &&
              resolveSubmissionAttachmentKeys(
                activeAssignment.submissionAttachmentKeys,
                attachmentKey,
              ).length > 1 ? (
                <StudentAnnotatedPhotoComparison
                  annotatedAttachmentKey={null}
                  originalAttachmentKeys={resolveSubmissionAttachmentKeys(
                    activeAssignment.submissionAttachmentKeys,
                    attachmentKey,
                  )}
                  gradePendingRelease={Boolean(activeAssignment.gradePendingRelease)}
                />
              ) : canEditAnswers && attachmentKeys.length > 0 ? (
                <div className="space-y-2.5" data-testid="student-attachment-queue">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                    <span>
                      已添加 {attachmentKeys.length} 页附件（支持多选追加、上下调序，最多{" "}
                      {MAX_STUDENT_ATTACHMENTS} 页）
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {attachmentKeys.map((key, idx) =>
                      renderAttachmentCard(key, {
                        editable: true,
                        testIdPrefix:
                          idx === 0 ? "student-attachment" : `student-attachment-${idx}`,
                        pageIndex: idx,
                        totalPages: attachmentKeys.length,
                        onMoveUp: () => handleMoveAttachment(idx, -1),
                        onMoveDown: () => handleMoveAttachment(idx, 1),
                        onDelete: () => handleDeleteAttachmentAt(idx),
                      }),
                    )}
                  </div>
                </div>
              ) : attachmentKey ? (
                renderAttachmentCard(attachmentKey, {
                  editable: canEditAnswers,
                  testIdPrefix: "student-attachment",
                })
              ) : null}

              {uploading && uploadProgress ? (
                <div
                  data-testid="student-attachment-upload-progress"
                  className="space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/40 p-3 text-xs text-ink-muted"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="truncate">
                      正在上传：{uploadProgress.currentFileName}
                    </span>
                    <span className="tabular-nums">
                      {uploadProgress.completed} / {uploadProgress.total}
                    </span>
                  </div>
                  <Progress
                    value={
                      uploadProgress.total > 0
                        ? Math.round((uploadProgress.completed / uploadProgress.total) * 100)
                        : 0
                    }
                  />
                </div>
              ) : null}

              {canEditAnswers && failedUploads.length > 0 ? (
                <div
                  data-testid="student-attachment-failed-list"
                  className="space-y-2 rounded-sm border border-red/40 bg-paper-shade/40 p-3"
                >
                  <p className="text-xs font-semibold text-red">
                    以下 {failedUploads.length} 个文件上传失败（已成功的附件不受影响）：
                  </p>
                  <div className="space-y-1.5">
                    {failedUploads.map((item) => (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-ink">{item.file.name}</p>
                          <p className="truncate text-ink-muted">{item.error}</p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8 px-2 text-xs"
                            disabled={uploading}
                            data-testid="student-attachment-retry-btn"
                            onClick={() => void handleRetryFailedUpload(item.id)}
                          >
                            <RotateCcw className="size-3.5" />
                            <span>重试</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-8 px-2 text-xs text-ink-muted"
                            aria-label={`移除失败项：${item.file.name}`}
                            onClick={() => handleDismissFailedUpload(item.id)}
                          >
                            <X className="size-3.5" />
                            <span>移除</span>
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="image/*,.pdf"
                    className="hidden"
                    data-testid="upload-attachment-input"
                    onChange={(e) => void handleFileChange(e)}
                  />
                  {canEditAnswers ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={uploading || attachmentKeys.length >= MAX_STUDENT_ATTACHMENTS}
                      data-testid="upload-attachment-btn"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <FileUp className="size-4" />
                      <span>
                        {uploading
                          ? uploadProgress
                            ? `上传中 (${uploadProgress.completed}/${uploadProgress.total})...`
                            : "上传中..."
                          : attachmentKeys.length > 0
                            ? "继续添加附件"
                            : "上传拍照/手写附件"}
                      </span>
                    </Button>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {activeAssignment.submissionStatus === "submitted" ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => void handleUnsubmit()}>
                      <RotateCcw className="size-4" />
                      <span>撤回修改</span>
                    </Button>
                  ) : null}
                  {canEditAnswers ? (
                    <Button
                      type="button"
                      data-testid="submit-assignment-btn"
                      disabled={submitting}
                      onClick={() => {
                        const latestAnsweredCount = questions.filter(
                          (q) => (latestQuizAnswersRef.current[q.id] ?? "").trim().length > 0,
                        ).length;
                        const latestHasEssayOrAttachment =
                          latestAnswerTextRef.current.trim().length > 0 || attachmentKeys.length > 0;
                        const latestUnansweredCount =
                          questions.length > 0
                            ? Math.max(0, questions.length - latestAnsweredCount)
                            : latestHasEssayOrAttachment
                              ? 0
                              : 1;
                        const latestCanDirectSubmit =
                          latestUnansweredCount === 0 && !isExamLocked;
                        if (latestCanDirectSubmit) {
                          void handleConfirmSubmit();
                        } else {
                          setHasEssayText(latestAnswerTextRef.current.trim().length > 0);
                          setQuizAnswers({ ...latestQuizAnswersRef.current });
                          setSubmitConfirmOpen(true);
                        }
                      }}
                    >
                      <Send className="size-4" />
                      <span>{submitting ? "正在提交..." : "提交活页答卷"}</span>
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}
        </Paper>

        {/* 作业附件站内统一预览工作台（支持 PDF / 图片 / 文本 / 音视频 / 二进制下载） */}
        <InAppDocumentPreviewDialog
          open={Boolean(previewAttachmentKey)}
          onOpenChange={(open) => {
            if (!open) setPreviewAttachmentKey(null);
          }}
          url={
            activePreviewAttachmentKey
              ? safeBuildStorageUrl(activePreviewAttachmentKey, "inline")
              : null
          }
          downloadUrl={
            activePreviewAttachmentKey
              ? safeBuildStorageUrl(activePreviewAttachmentKey, "attachment")
              : null
          }
          title={
            activePreviewAttachmentKey
              ? getAttachmentDisplayName(activePreviewAttachmentKey)
              : "附件预览"
          }
          filename={
            activePreviewAttachmentKey
              ? getAttachmentDisplayName(activePreviewAttachmentKey)
              : undefined
          }
          testId="student-attachment-lightbox"
        />

        {/* 学生端学科互动教具抽屉（仅可编辑且非考试锁态可打开） */}
        {subjectToolsDrawerMounted ? (
          <StudentSubjectToolsDrawer
            open={subjectToolsDrawerOpen && canUseSubjectTools}
            onOpenChange={setSubjectToolsDrawerOpen}
            subject={assignmentSubject}
            canInsert={canUseSubjectTools}
            onInsertBlock={handleInsertSubjectToolBlock}
          />
        ) : null}

        {/* 提交前二次确认 AlertDialog（存在未作答题或限时测验手动交卷时提示） */}
        <AlertDialog open={submitConfirmOpen} onOpenChange={setSubmitConfirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {unansweredCount > 0
                  ? `还有 ${unansweredCount} 道题未作答，确认提交吗？`
                  : "确认提交这份活页答卷吗？"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {unansweredCount > 0
                  ? questions.length > 0
                    ? `当前已完成 ${answeredCount} / ${questions.length} 题，仍有 ${unansweredCount} 道未作答题。提交后老师将收到你的答卷并开始批阅。`
                    : "当前作答区尚未填写内容或上传手写附件。提交后老师将收到你的答卷并开始批阅。"
                  : "提交后老师将收到你的答卷并开始批阅。请确认所有必填题目与解题过程均已检查无误。"}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>再检查一下</AlertDialogCancel>
              <AlertDialogAction onClick={() => void handleConfirmSubmit()} disabled={submitting}>
                {submitting ? "正在提交..." : "确认提交"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    );
  }

  // =================== 作业目录态 ===================
  return (
    <div className="flex flex-col gap-6" data-student-view="assignments">
      <Paper stock="paper" rules="none" seed="student-assignments-header" className="space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-hand text-2xl font-bold text-ink">我的活页作业本</h2>
            <p className="text-sm text-ink-muted">
              点击任意作业进入专注单栏活页答题纸，支持云端草稿、公式快捷输入与考后一键收录错题
            </p>
          </div>
          <Stamp
            text={getAssignmentCountStampText(assignments.length, locale)}
            shape="round"
            ink="ink-you"
            size={60}
            tilt={-4}
            seed="student-asg-count-stamp"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-line bg-paper-shade/40 p-0.5">
              <Button
                type="button"
                size="xs"
                variant={viewMode === "list" ? "default" : "ghost"}
                onClick={() => setViewMode("list")}
                data-testid="student-assignments-mode-list"
              >
                <List className="size-3.5" />
                <span>列表</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant={viewMode === "calendar" ? "default" : "ghost"}
                onClick={() => setViewMode("calendar")}
                data-testid="student-assignments-mode-calendar"
              >
                <CalendarDays className="size-3.5" />
                <span>日历与待办</span>
              </Button>
            </div>

            {viewMode === "list" ? (
              <ScrollCueContainer direction="horizontal" className="max-w-full">
                <div
                  role="group"
                  aria-label="按作业状态筛选"
                  data-testid="assignments-status-tabs"
                  className="inline-flex items-center gap-1.5 rounded-full border border-line-soft bg-paper-shade/60 p-1"
                >
                  {(
                    [
                      {
                        value: "pending" as const,
                        testId: "assignments-tab-pending",
                        label: `待完成 (${tabCounts.pending}${tabCounts.overdue > 0 ? ` · ${tabCounts.overdue} 逾期` : ""})`,
                      },
                      {
                        value: "submitted" as const,
                        testId: "assignments-tab-submitted",
                        label: `已提交 (${tabCounts.submitted})`,
                      },
                      {
                        value: "graded" as const,
                        testId: "assignments-tab-graded",
                        label: `已批改 (${tabCounts.graded})`,
                      },
                    ] as const
                  ).map((item) => (
                    <Button
                      key={item.value}
                      type="button"
                      size="sm"
                      variant={filter === item.value ? "default" : "ghost"}
                      aria-pressed={filter === item.value}
                      data-testid={item.testId}
                      onClick={() => setFilter(item.value)}
                      className="h-8 rounded-full px-3 text-xs whitespace-nowrap"
                    >
                      {item.label}
                    </Button>
                  ))}
                </div>
              </ScrollCueContainer>
            ) : null}
          </div>

          {viewMode === "list" ? (
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索作业标题或班级..."
              className="w-full sm:w-64"
              aria-label="搜索作业"
            />
          ) : null}
        </div>
      </Paper>

      {viewMode === "calendar" ? (
        <AssignmentDeadlineCalendar
          items={calendarItems}
          role="student"
          calendarTitle="我的作业截止日历"
          onSelectAssignment={(item) => setActiveId(item.id)}
        />
      ) : filteredAssignments.length === 0 ? (
        <Paper stock="index-card" rules="none" seed="student-asg-empty" className="p-8">
          <Empty>
            <EmptyMedia pose="write" size={84} seed="student-asg-empty-mascot" />
            <EmptyHeader>
              <EmptyTitle>当前筛选下没有作业</EmptyTitle>
              <EmptyDescription>
                切换上方状态标签或清空关键词，看看其他学科的活页练习吧。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Paper>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {filteredAssignments.map((asg) => {
            const stamp = getAssignmentStatusStamp(asg, locale);
            return (
              <IndexCard key={asg.id} rules="none" seed={getAssignmentCardPoolSeed(asg.id)} hole>
                <IndexCardHeader className="h-auto min-h-[49px] flex-row items-start justify-between gap-3 pt-2 pb-2.5">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">{asg.className}</Badge>
                      <Badge variant="secondary">
                        {asg.assignmentType === "quiz" ? "限时测验" : "日常作业"}
                      </Badge>
                      {asg.isOverdue ? (
                        <Badge
                          variant="destructive"
                          data-testid={`assignment-overdue-badge-${asg.id}`}
                        >
                          已逾期置顶
                        </Badge>
                      ) : null}
                      {asg.timeLimitMinutes ? (
                        <Badge variant="outline" className="gap-1">
                          <Lock className="size-3" />
                          {asg.timeLimitMinutes} 分钟
                        </Badge>
                      ) : null}
                    </div>
                    <IndexCardTitle className="font-hand text-base leading-snug font-bold text-ink">
                      {asg.titleZh}
                    </IndexCardTitle>
                  </div>
                  <Stamp
                    text={stamp.text}
                    shape="rect"
                    ink={stamp.ink}
                    w={72}
                    h={28}
                    tilt={-3}
                    seed={`card-stamp-${stamp.text}`}
                  />
                </IndexCardHeader>

                <IndexCardContent className="space-y-2 pt-2 text-sm text-ink-soft">
                  <p className="line-clamp-2">
                    {stripSubjectToolBlocksForSpeech(asg.descriptionZh) ||
                      "请按要求完成本题单并在截止时间前提交。"}
                  </p>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
                    <span className="flex items-center gap-1.5 tabular-nums">
                      <span>截止：{formatShortMonthDayTime(asg.effectiveDueAt || asg.dueAt, "灵活安排")}</span>
                      {asg.isExtended ? (
                        <Badge
                          variant="outline"
                          disableInk
                          data-testid={`student-assignment-list-extended-badge-${asg.id}`}
                          className="border-ink-you/50 bg-ink-you/10 px-1.5 py-0 text-xs text-ink-you"
                          title={
                            asg.originalDueAt
                              ? `原截止：${formatShortMonthDayTime(asg.originalDueAt)}${asg.extensionReason ? ` · ${asg.extensionReason}` : ""}`
                              : asg.extensionReason || "老师已延期"
                          }
                        >
                          已延期
                        </Badge>
                      ) : null}
                    </span>
                    <span className="tabular-nums">满分：{asg.maxScore} 分</span>
                    <span className="tabular-nums">{formatAssignmentQuestionCountLabel(asg)}</span>
                  </div>
                </IndexCardContent>

                <IndexCardFooter className="flex items-center justify-between gap-2">
                  {asg.submissionStatus === "graded" ? (
                    <span className="flex items-center gap-1 text-xs font-bold text-green">
                      <CheckCircle2 className="size-3.5" />
                      得分 {asg.score ?? "--"} / {asg.maxScore}
                    </span>
                  ) : (
                    <span className="text-xs text-ink-muted">
                      {asg.submissionStatus === "submitted" ? "已提交待批阅" : "点击展开单栏活页答题纸"}
                    </span>
                  )}

                  <Button
                    type="button"
                    size="sm"
                    variant={
                      asg.submissionStatus === "pending" || asg.submissionStatus === "returned"
                        ? "default"
                        : "outline"
                    }
                    onClick={() => handleOpenAssignment(asg)}
                  >
                    {asg.submissionStatus === "graded"
                      ? "查看红笔批改"
                      : asg.submissionStatus === "submitted"
                        ? "查看已交答卷"
                        : asg.assignmentType === "quiz"
                          ? "开始限时测验"
                          : "打开答题纸"}
                  </Button>
                </IndexCardFooter>
              </IndexCard>
            );
          })}
        </div>
      )}
    </div>
  );
});
