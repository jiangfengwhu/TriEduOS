import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  BookMarked,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileUp,
  Lock,
  Play,
  RotateCcw,
  Save,
  Send,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import type {
  AssignmentQuestion,
  StartAssignmentResponse,
  StudentAssignmentDetail,
} from "@shared/types";
import {
  buildStorageDownloadUrl,
  importMistakeFromSubmission,
  saveAssignmentDraft,
  startStudentAssignment,
  submitStudentAssignment,
  unsubmitStudentAssignment,
  uploadStorageFile,
} from "@/api";
import { useRegisterAssistantContext } from "@/features/agent/GlobalAssistantContext";
import { ReadAloudButton } from "@/features/shared/ReadAloudButton";
import { VoiceAudioBubble } from "@/features/shared/VoiceAudioBubble";
import {
  stripSubjectToolBlocksForSpeech,
  SubjectToolContentRenderer,
} from "@/features/subject-tools";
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ClassCommentThread } from "@/features/shared/ClassCommentThread";
import {
  formatSecondsClock,
  formatShortDate,
  useStudentSandboxWriteGuard,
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

  return (
    <Stamp
      text={formatSecondsClock(remainingSeconds)}
      shape="rect"
      ink={isUrgent ? "red" : "ink-you"}
      w={84}
      h={30}
      tilt={-2}
      seed="quiz-countdown-stamp"
      className="ll-num tabular-nums"
      data-testid="exam-countdown-badge"
      data-urgent={isUrgent ? "true" : "false"}
    />
  );
});

export interface StudentAssignmentsViewProps {
  assignments: StudentAssignmentDetail[];
  userId?: string | null;
  studentId?: string | null;
  studentName?: string | null;
  initialAssignmentId?: string | null;
  onClearInitialAssignment?: () => void;
  onRefreshHub?: () => void;
  onNavigateTab?: (tab: StudentTabId) => void;
  onNavigateMistakes?: () => void;
  onLaunchTutor?: (ctx?: TutorLaunchContext) => void;
  onExamLockChange?: (locked: boolean) => void;
}

type StatusFilter = "all" | "pending" | "submitted" | "graded" | "overdue";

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

function getStatusStamp(asg: StudentAssignmentDetail): {
  text: string;
  labelZh: string;
  ink: "ink" | "ink-you" | "red" | "green";
} {
  if (asg.submissionStatus === "graded") {
    return {
      text: asg.score !== null ? `${asg.score} PTS` : "GRADED",
      labelZh: asg.score !== null ? `已批改 ${asg.score} 分` : "已批改",
      ink: "red",
    };
  }
  if (asg.submissionStatus === "submitted") {
    return { text: "DONE", labelZh: "已提交", ink: "green" };
  }
  if (asg.submissionStatus === "returned") {
    return { text: "REDO", labelZh: "待订正", ink: "red" };
  }
  if (asg.isOverdue) {
    return { text: "LATE", labelZh: "已逾期", ink: "red" };
  }
  return {
    text: asg.assignmentType === "quiz" ? "QUIZ" : "TODO",
    labelZh: asg.assignmentType === "quiz" ? "限时测验" : "待完成",
    ink: "ink-you",
  };
}

function isMultipleChoiceQuestion(q: AssignmentQuestion): boolean {
  return q.type === "multiple_choice" || Boolean(q.allowMultiple);
}

function isSingleChoiceQuestion(q: AssignmentQuestion): boolean {
  return q.type === "single_choice" || (q.type === "multiple-choice" && !q.allowMultiple);
}

export function StudentAssignmentsView({
  assignments,
  initialAssignmentId,
  onClearInitialAssignment,
  onRefreshHub,
  onNavigateMistakes,
  onLaunchTutor,
  onExamLockChange,
}: StudentAssignmentsViewProps) {
  const { isSandbox, guardWrite } = useStudentSandboxWriteGuard();
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(initialAssignmentId ?? null);

  // Exam / homework draft state
  const [answerText, setAnswerText] = useState("");
  const [quizAnswers, setQuizAnswers] = useState<Record<string, string>>({});
  const [attachmentKey, setAttachmentKey] = useState<string | null>(null);
  const [activeQuestionId, setActiveQuestionId] = useState<string | null>(null);
  const [draftStatus, setDraftStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [draftDirtyVersion, setDraftDirtyVersion] = useState(0);
  const draftDirtyVersionRef = useRef(0);
  const [stemBarOpen, setStemBarOpen] = useState(false);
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
  const autoSubmittedKeyRef = useRef<string | null>(null);
  const autoSubmitInFlightRef = useRef(false);

  useEffect(() => {
    if (initialAssignmentId) {
      setActiveId(initialAssignmentId);
      onClearInitialAssignment?.();
    }
  }, [initialAssignmentId, onClearInitialAssignment]);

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

  // Hydrate form state when opening an assignment
  useEffect(() => {
    if (!activeAssignment) return;
    const cloud = activeAssignment.cloudDraft;
    setAnswerText(cloud?.answerText ?? activeAssignment.submissionContent ?? "");
    const initialMap: Record<string, string> = {};
    for (const item of activeAssignment.quizAnswers ?? []) {
      initialMap[item.questionId] = item.answer;
    }
    if (cloud?.quizAnswers) {
      Object.assign(initialMap, cloud.quizAnswers);
    }
    setQuizAnswers(initialMap);
    setAttachmentKey(cloud?.attachmentKey ?? activeAssignment.submissionAttachmentKey ?? null);
    setDraftStatus("idle");
    setDraftSavedAt(activeAssignment.draftUpdatedAt ?? null);
    draftDirtyVersionRef.current = 0;
    setDraftDirtyVersion(0);
    setStemBarOpen(isStemAssignment(activeAssignment));
    setTabSwitchWarnings(0);
    setStartQuizError(null);
    setActiveQuestionId(activeAssignment.questions?.[0]?.id ?? null);
  }, [activeAssignment]);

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

  // Strict exam anti-spoiler lock when taking or preparing to start an active quiz
  const isExamLocked = Boolean(
    activeAssignment && activeAssignment.assignmentType === "quiz" && isEditable,
  );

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
    return () => {
      onExamLockChange?.(false);
    };
  }, [isExamLocked, onExamLockChange]);

  // Latest submission snapshot for stable onExpire auto-submit callback
  const latestAutoSubmitContextRef = useRef({
    activeAssignment,
    answerText,
    quizAnswers,
    attachmentKey,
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
      answerText,
      quizAnswers,
      attachmentKey,
      isExamLocked,
      isSandbox,
      submitting,
      quizTiming,
      guardWrite,
      onRefreshHub,
    };
  }, [
    activeAssignment,
    answerText,
    attachmentKey,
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
    const formattedQuizAnswers = Object.entries(ctx.quizAnswers).map(([questionId, answer]) => ({
      questionId,
      answer,
    }));
    void submitStudentAssignment(assignmentId, {
      content: ctx.answerText.trim(),
      quizAnswers: formattedQuizAnswers.length > 0 ? formattedQuizAnswers : undefined,
      attachmentKey: ctx.attachmentKey,
    })
      .then(() => {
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

  const markDraftDirty = useCallback(() => {
    draftDirtyVersionRef.current += 1;
    setDraftDirtyVersion(draftDirtyVersionRef.current);
  }, []);

  const handleSaveDraft = useCallback(
    async (silent = false) => {
      if (!activeAssignment || !canEditAnswers) return;
      if (isSandbox) {
        if (!silent) guardWrite("保存作业草稿");
        return;
      }
      const saveVersion = draftDirtyVersionRef.current;
      setDraftStatus("saving");
      try {
        const res = await saveAssignmentDraft(activeAssignment.id, {
          answerText,
          quizAnswers,
          attachmentKey,
          flaggedQuestionIds: [],
        });
        setDraftStatus("saved");
        setDraftSavedAt(res.draftUpdatedAt);
        if (draftDirtyVersionRef.current === saveVersion) {
          draftDirtyVersionRef.current = 0;
          setDraftDirtyVersion(0);
        }
        if (!silent) toast.success("草稿已自动同步到云端活页本");
      } catch (err) {
        setDraftStatus("idle");
        if (!silent) {
          toast.error(err instanceof Error ? err.message : "草稿保存失败");
        }
      }
    },
    [activeAssignment, answerText, attachmentKey, canEditAnswers, guardWrite, isSandbox, quizAnswers],
  );

  // 区分初始 hydrate 与用户编辑：用户修改答案/附件停顿 1.5 秒后静默自动保存（沙箱只读态及未开考门禁态静默跳过）
  useEffect(() => {
    if (
      !activeAssignment ||
      !canEditAnswers ||
      isSandbox ||
      submitting ||
      autoSubmitInFlightRef.current ||
      draftDirtyVersion === 0
    ) {
      return;
    }
    const timer = setTimeout(() => {
      void handleSaveDraft(true);
    }, DRAFT_AUTOSAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [activeAssignment, canEditAnswers, draftDirtyVersion, handleSaveDraft, isSandbox, submitting]);

  const handleInsertSymbol = (symbol: string) => {
    if (!canEditAnswers) return;
    if (activeQuestionId && activeAssignment?.questions?.length) {
      setQuizAnswers((prev) => ({
        ...prev,
        [activeQuestionId]: `${prev[activeQuestionId] ?? ""}${symbol}`,
      }));
    } else {
      setAnswerText((prev) => `${prev}${symbol}`);
    }
    markDraftDirty();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeAssignment) return;
    if (!guardWrite("上传答题拍照/附件")) return;
    setUploading(true);
    try {
      const uploaded = await uploadStorageFile({
        file,
        category: "homework",
        scopeId: activeAssignment.id,
      });
      setAttachmentKey(uploaded.object.key);
      markDraftDirty();
      toast.success(`已上传附件：${file.name}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "附件上传失败");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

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
      const formattedQuizAnswers = Object.entries(quizAnswers).map(([questionId, answer]) => ({
        questionId,
        answer,
      }));
      await submitStudentAssignment(submittedAssignmentId, {
        content: answerText.trim(),
        quizAnswers: formattedQuizAnswers.length > 0 ? formattedQuizAnswers : undefined,
        attachmentKey,
      });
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

  const filteredAssignments = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assignments.filter((a) => {
      if (filter === "pending" && a.submissionStatus !== "pending" && a.submissionStatus !== "returned") {
        return false;
      }
      if (filter === "submitted" && a.submissionStatus !== "submitted") return false;
      if (filter === "graded" && a.submissionStatus !== "graded") return false;
      if (filter === "overdue" && !a.isOverdue) return false;
      if (q) {
        const hay = `${a.titleZh} ${a.className} ${a.descriptionZh}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [assignments, filter, query]);

  // =================== 专注单栏活页答题纸态 ===================
  if (activeAssignment) {
    const statusStamp = getStatusStamp(activeAssignment);
    const questions = activeAssignment.questions ?? [];
    const rubricScores = activeAssignment.rubricScores ?? [];
    const questionGrades = activeAssignment.questionGrades ?? [];
    const answeredCount = questions.filter((q) => (quizAnswers[q.id] ?? "").trim().length > 0).length;
    const unansweredCount =
      questions.length > 0
        ? Math.max(0, questions.length - answeredCount)
        : answerText.trim().length > 0
          ? 0
          : 1;
    const progressPct =
      questions.length > 0 ? Math.round((answeredCount / questions.length) * 100) : answerText.trim() ? 100 : 0;
    const canDirectSubmit = progressPct === 100 && unansweredCount === 0 && !isExamLocked;

    return (
      <div className="flex flex-col gap-6" data-student-view="assignment-sheet">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink
                  href="#assignments"
                  onClick={(e) => {
                    e.preventDefault();
                    setActiveId(null);
                  }}
                >
                  我的作业本
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{activeAssignment.titleZh}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>

          <Button type="button" variant="outline" size="sm" onClick={() => setActiveId(null)}>
            <ArrowLeft className="size-4" />
            <span>返回作业目录</span>
          </Button>
        </div>

        {/* 考场专注防泄题锁定提示 */}
        {isExamLocked ? (
          <Alert data-exam-lock="true">
            <ShieldAlert className="size-4 text-red" />
            <AlertTitle className="flex flex-wrap items-center gap-2">
              <span>限时测验考场专注模式已开启</span>
              <Badge variant="destructive">AI 助手与答案提示已锁定</Badge>
            </AlertTitle>
            <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span>
                {needsQuizStartGate
                  ? "请先阅读下方测验说明并点击「确认开始测验」，开考后系统将同步服务端时间并正式启动倒计时。"
                  : `为保证测验公平与真实检测效果，交卷前已自动锁定全局个人 AI 助手，请独立完成作答。${
                      tabSwitchWarnings > 0
                        ? `（已检测到 ${tabSwitchWarnings} 次切屏提醒，请保持专注）`
                        : ""
                    }`}
              </span>
              {!needsQuizStartGate && quizTiming !== null ? (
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
                遇到卡壳题？可随时唤起右侧「苏格拉底助教」获取循序渐进的思路点拨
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

        {/* 单栏活页考卷纸 */}
        <Paper
          stock="paper"
          rules="ruled"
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
                <span>满分 {activeAssignment.maxScore} 分</span>
                <span>·</span>
                <span className="flex items-center gap-1">
                  <Clock className="size-3.5" />
                  截止 {formatShortDate(activeAssignment.dueAt)}
                </span>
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

          {/* 作答进度与自动草稿指示 */}
          {canEditAnswers ? (
            <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                <span>作答完成度：{progressPct}%</span>
                <div className="flex items-center gap-2">
                  <span>
                    {draftStatus === "saving"
                      ? "正在同步草稿..."
                      : draftSavedAt
                        ? `草稿已保存 (${formatShortDate(draftSavedAt)})`
                        : "支持云端草稿自动保存"}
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
          {activeAssignment.submissionStatus === "returned" && activeAssignment.returnReason ? (
            <StickyNote color="pink" seed="returned-note" tilt={false}>
              <StickyNoteTitle className="text-sm font-bold">老师退回订正说明</StickyNoteTitle>
              <StickyNoteContent className="text-sm">{activeAssignment.returnReason}</StickyNoteContent>
            </StickyNote>
          ) : null}

          {/* 已批改评语便签与量规得分 */}
          {activeAssignment.submissionStatus === "graded" ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
                <div className="md:col-span-7">
                  <StickyNote color="yellow" seed={`feedback-${activeAssignment.id}`} tilt={false}>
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
                      <p>
                        {activeAssignment.feedback || "整体书写工整，解题逻辑清晰，继续保持！"}
                      </p>
                      {activeAssignment.voiceFeedbackKey ? (
                        <VoiceAudioBubble
                          src={buildStorageDownloadUrl(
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
                      批改时间：{formatShortDate(activeAssignment.gradedAt)}
                    </StickyNoteFooter>
                  </StickyNote>
                </div>
                <div className="flex flex-col justify-between gap-3 md:col-span-5">
                  <Paper stock="index-card" seed="graded-actions" className="space-y-3 p-4">
                    <p className="font-hand text-base font-bold text-ink">考后复盘收录</p>
                    <p className="text-xs leading-relaxed text-ink-muted">
                      把本次答卷中的薄弱题一键收入活页错题本，系统将自动安排科学间隔复习。
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void handleImportMistakes()}
                      disabled={importingMistakes || !activeAssignment.submissionId}
                    >
                      <BookMarked className="size-4" />
                      <span>{importingMistakes ? "收录中..." : "一键收录错题到错题本"}</span>
                    </Button>
                  </Paper>
                </div>
              </div>

              {rubricScores.length > 0 ? (
                <div className="space-y-2">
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
                  本测验共 {questions.length} 道题，满分 {activeAssignment.maxScore} 分。点击下方「确认开始测验」后，系统将向服务端登记正式开考时间并启动倒计时，答题期间将保持防作弊锁定，时间截止后自动交卷。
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

          {/* STEM 公式快捷符号栏（理科默认展开，非理科默认收起） */}
          {canEditAnswers ? (
            <div className="space-y-2" data-testid="stem-toolbar-section">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-ink-muted">
                  STEM 数理公式快捷符号栏（点击插入）
                </p>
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
              {stemBarOpen ? (
                <div className="flex flex-wrap gap-1.5" data-testid="stem-symbols-panel">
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
              ) : null}
            </div>
          ) : null}

          {/* 题目列表与作答区（未开考门禁态隐藏作答输入与交卷入口） */}
          {!needsQuizStartGate && questions.length > 0 ? (
            <div className="space-y-5">
              {questions.map((q, idx) => {
                const currentVal = quizAnswers[q.id] ?? "";
                const grade = questionGrades.find((g) => g.questionId === q.id);
                const selectedMulti = currentVal
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean);

                return (
                  <Paper
                    key={q.id}
                    stock="slip"
                    seed={`question-${q.id}`}
                    className="space-y-3 p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="font-hand text-base font-bold text-ink">
                        第 {idx + 1} 题：{q.prompt}
                      </p>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline">{q.points} 分</Badge>
                        {grade ? (
                          <Badge variant={grade.isCorrect ? "secondary" : "destructive"}>
                            {grade.earnedPoints ?? 0} / {grade.maxPoints} 分
                          </Badge>
                        ) : null}
                      </div>
                    </div>

                    {isSingleChoiceQuestion(q) && q.options && q.options.length > 0 ? (
                      <RadioGroup
                        value={currentVal}
                        onValueChange={(val) => {
                          setActiveQuestionId(q.id);
                          setQuizAnswers((prev) => ({ ...prev, [q.id]: val }));
                          markDraftDirty();
                        }}
                        disabled={!canEditAnswers}
                        className="space-y-2"
                      >
                        {q.options.map((opt, oIdx) => {
                          const optKey = q.optionKeys?.[oIdx] ?? String.fromCharCode(65 + oIdx);
                          return (
                            <div key={optKey} className="flex items-center gap-2.5">
                              <RadioGroupItem value={optKey} id={`${q.id}-${optKey}`} />
                              <Label htmlFor={`${q.id}-${optKey}`} className="cursor-pointer text-sm">
                                {optKey}. {opt}
                              </Label>
                            </div>
                          );
                        })}
                      </RadioGroup>
                    ) : isMultipleChoiceQuestion(q) && q.options && q.options.length > 0 ? (
                      <div className="space-y-2">
                        {q.options.map((opt, oIdx) => {
                          const optKey = q.optionKeys?.[oIdx] ?? String.fromCharCode(65 + oIdx);
                          const checked = selectedMulti.includes(optKey);
                          return (
                            <div key={optKey} className="flex items-center gap-2.5">
                              <Checkbox
                                id={`${q.id}-${optKey}`}
                                checked={checked}
                                disabled={!canEditAnswers}
                                onCheckedChange={(nextChecked) => {
                                  setActiveQuestionId(q.id);
                                  const nextSet = new Set(selectedMulti);
                                  if (nextChecked) nextSet.add(optKey);
                                  else nextSet.delete(optKey);
                                  setQuizAnswers((prev) => ({
                                    ...prev,
                                    [q.id]: Array.from(nextSet).sort().join(","),
                                  }));
                                  markDraftDirty();
                                }}
                              />
                              <Label htmlFor={`${q.id}-${optKey}`} className="cursor-pointer text-sm">
                                {optKey}. {opt}
                              </Label>
                            </div>
                          );
                        })}
                      </div>
                    ) : q.type === "true_false" ? (
                      <RadioGroup
                        value={currentVal}
                        onValueChange={(val) => {
                          setActiveQuestionId(q.id);
                          setQuizAnswers((prev) => ({ ...prev, [q.id]: val }));
                          markDraftDirty();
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
                      <Textarea
                        value={currentVal}
                        onFocus={() => setActiveQuestionId(q.id)}
                        onChange={(e) => {
                          setQuizAnswers((prev) => ({ ...prev, [q.id]: e.target.value }));
                          markDraftDirty();
                        }}
                        disabled={!canEditAnswers}
                        rows={3}
                        placeholder="在此写下你的解题步骤与答案..."
                      />
                    )}

                    {grade?.comment ? (
                      <p className="text-xs text-red">老师批注：{grade.comment}</p>
                    ) : null}
                  </Paper>
                );
              })}
            </div>
          ) : null}

          {/* 综合主观作答区与拍照附件上传 */}
          {!needsQuizStartGate ? (
            <div className="space-y-3">
              <Label htmlFor="student-assignment-essay" className="font-hand text-base font-bold text-ink">
                {questions.length > 0 ? "补充解答过程 / 纸质作业说明" : "活页作答区"}
              </Label>
              <Textarea
                id="student-assignment-essay"
                value={answerText}
                onFocus={() => setActiveQuestionId(null)}
                onChange={(e) => {
                  setAnswerText(e.target.value);
                  markDraftDirty();
                }}
                disabled={!canEditAnswers}
                rows={5}
                placeholder="在这里写出你的解题思路、推导过程或作业心得..."
              />

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*,.pdf"
                    className="hidden"
                    onChange={(e) => void handleFileChange(e)}
                  />
                  {canEditAnswers ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={uploading}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <FileUp className="size-4" />
                      <span>{uploading ? "上传中..." : "上传拍照/手写附件"}</span>
                    </Button>
                  ) : null}
                  {attachmentKey ? (
                    <Badge variant="secondary">已附手写附件：{attachmentKey.split("/").pop()}</Badge>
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
                        if (canDirectSubmit) {
                          void handleConfirmSubmit();
                        } else {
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
                    : "当前作答区尚未填写内容。提交后老师将收到你的答卷并开始批阅。"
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
      <Paper stock="paper" rules="ruled" seed="student-assignments-header" className="space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-hand text-2xl font-bold text-ink">我的活页作业本</h2>
            <p className="text-sm text-ink-muted">
              点击任意作业进入专注单栏活页答题纸，支持云端草稿、公式快捷输入与考后一键收录错题
            </p>
          </div>
          <Stamp
            text={`${assignments.length} TASKS`}
            shape="round"
            ink="ink-you"
            size={60}
            tilt={-4}
            seed="student-asg-count-stamp"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs value={filter} onValueChange={(v) => setFilter(v as StatusFilter)}>
            <TabsList>
              <TabsTrigger value="all">全部 ({assignments.length})</TabsTrigger>
              <TabsTrigger value="pending">
                待完成 (
                {
                  assignments.filter(
                    (a) => a.submissionStatus === "pending" || a.submissionStatus === "returned",
                  ).length
                }
                )
              </TabsTrigger>
              <TabsTrigger value="submitted">
                已提交 ({assignments.filter((a) => a.submissionStatus === "submitted").length})
              </TabsTrigger>
              <TabsTrigger value="graded">
                已批改 ({assignments.filter((a) => a.submissionStatus === "graded").length})
              </TabsTrigger>
              <TabsTrigger value="overdue">
                已逾期 ({assignments.filter((a) => a.isOverdue).length})
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索作业标题或班级..."
            className="w-full sm:w-64"
            aria-label="搜索作业"
          />
        </div>
      </Paper>

      {filteredAssignments.length === 0 ? (
        <Paper stock="index-card" seed="student-asg-empty" className="p-8">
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
            const stamp = getStatusStamp(asg);
            return (
              <IndexCard key={asg.id} seed={`student-asg-card-${asg.id}`} hole>
                <IndexCardHeader className="h-auto min-h-[49px] flex-row items-start justify-between gap-3 pt-2 pb-2.5">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">{asg.className}</Badge>
                      <Badge variant="secondary">
                        {asg.assignmentType === "quiz" ? "限时测验" : "日常作业"}
                      </Badge>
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
                    seed={`card-stamp-${asg.id}`}
                  />
                </IndexCardHeader>

                <IndexCardContent className="space-y-2 pt-2 text-sm text-ink-soft">
                  <p className="line-clamp-2">
                    {stripSubjectToolBlocksForSpeech(asg.descriptionZh) ||
                      "请按要求完成本题单并在截止时间前提交。"}
                  </p>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
                    <span>截止：{formatShortDate(asg.dueAt)}</span>
                    <span>满分：{asg.maxScore} 分</span>
                    <span>题目数：{asg.questions?.length ?? 0} 题</span>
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
}
