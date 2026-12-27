import {
  AlertTriangle,
  ArrowLeft,
  BookMarked,
  Camera,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Clock,
  Download,
  Eye,
  Flag,
  Layers,
  Lock,
  Maximize2,
  Paperclip,
  Pencil,
  Play,
  RotateCcw,
  Save,
  Send,
  Sigma,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { QuizAnswerItem, StudentAssignmentDetail } from "../../../shared/types";
import { useOptionalGlobalAgentActions } from "../../agent/GlobalAgentProvider";
import { InlineContextualAgentBar } from "../agent/InlineContextualAgentBar";
import { DividerRule, FolderTab, IndexCard, Paper, Stamp } from "../looseleaf";
import { useI18n } from "../../i18n/context";
import { useIsSandbox } from "../../context/SandboxContext";
import { SandboxWriteGuard } from "../SandboxWriteGuard";
import { safeScrollIntoView } from "../../lib/motion";
import {
  buildStorageDownloadUrl,
  importMistakeFromSubmission,
  saveAssignmentDraft,
  startStudentAssignment,
  submitStudentAssignment,
  unsubmitStudentAssignment,
  uploadStorageFile,
} from "../../lib/api";
import {
  evaluateStudentAssignmentPolicy,
  formatLatePolicyBadgeText,
  formatLatePolicyLockMessage,
  formatLateSubmissionStatusLabels,
  formatStudentDueDateTime,
} from "../../lib/assignment-deadline";
import { isGradePendingReleaseForViewer } from "../../lib/rubricUtils";
import { SubmissionVersionComparePanel } from "../teacher/SubmissionVersionComparePanel";
import {
  buildAutoSubmitPayload,
  buildCloudDraftPayload,
  buildServerFlaggedMap,
  buildServerQuizAnswerMap,
  computeClockOffsetMs,
  computeDeadlineMs,
  computeRemainingSeconds,
  isAssignmentDraftDirty,
  isNonRetryableAutoSubmitError,
  resolveDraftHydration,
  type LocalDraftPayload,
} from "../../lib/assignment-draft-timer";
import {
  formatCountdownClock,
  resolveTimedQuizAlertLevel,
  TimedQuizSubmissionLock,
  type LiveDraftSnapshot,
  type TimedQuizAutoSubmitPhase,
  type WorkspaceTimedQuizGuardController,
} from "../../lib/timed-quiz-guard";
import type { ProcessedPhotoResult } from "../../lib/image-preprocess";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { useFeatureFlags } from "../../lib/featureFlags";
import { useConfirm } from "../ui/ConfirmDialog";
import { FileUploadDropzone } from "../ui/FileUploadDropzone";
import { PhotoCaptureModal } from "../ui/PhotoCaptureModal";
import { RichContentRenderer } from "../ui/RichContentRenderer";
import { ContentFadeIn, SplitWorkbenchSkeleton } from "../ui/Skeleton";
import { LazyMathFormulaInput } from "../stem/LazyMathFormulaInput";
import {
  insertTextAtCursor,
  normalizeMathFormulaLocale,
  resolveGradedReadOnlyDisplay,
} from "../stem/stemWorkbenchUtils";
import type { TutorLaunchContext } from "./SocraticTutorPanel";

const LazyStemWorkbenchDrawer = lazy(() => import("../stem/StemWorkbenchDrawer"));

const MAX_STUDENT_UPLOAD_BYTES = 10 * 1024 * 1024;
const IMAGE_EXT_REGEX = /\.(png|jpe?g|webp|gif)$/i;

export interface StudentLateLockState {
  isPastDue: boolean;
  isLocked: boolean;
  lockReason: "block" | "window_expired" | null;
  graceDeadlineIso: string | null;
}

export function evaluateStudentLateLockState(
  asg: Pick<
    StudentAssignmentDetail,
    "dueAt" | "latePolicy" | "lateWindowMinutes" | "submissionStatus" | "status"
  >,
  nowMs: number,
): StudentLateLockState {
  if (asg.status !== "published" || asg.submissionStatus === "graded") {
    return { isPastDue: false, isLocked: false, lockReason: null, graceDeadlineIso: null };
  }
  const dueMs = Date.parse(asg.dueAt);
  if (Number.isNaN(dueMs) || nowMs <= dueMs) {
    return { isPastDue: false, isLocked: false, lockReason: null, graceDeadlineIso: null };
  }
  const policy = asg.latePolicy ?? "allow";
  if (policy === "block") {
    return { isPastDue: true, isLocked: true, lockReason: "block", graceDeadlineIso: null };
  }
  if (policy === "window") {
    const windowMin = Math.max(0, asg.lateWindowMinutes ?? 0);
    const graceMs = dueMs + windowMin * 60_000;
    const graceDeadlineIso = new Date(graceMs).toISOString();
    if (nowMs > graceMs) {
      return {
        isPastDue: true,
        isLocked: true,
        lockReason: "window_expired",
        graceDeadlineIso,
      };
    }
    return { isPastDue: true, isLocked: false, lockReason: null, graceDeadlineIso };
  }
  return { isPastDue: true, isLocked: false, lockReason: null, graceDeadlineIso: null };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface ReturnedOriginalSnapshot {
  content: string;
  quizAnswers: Record<string, string>;
  attachmentKey: string | null;
}

interface StudentAssignmentsPanelProps {
  currentUserId: string;
  assignments: StudentAssignmentDetail[];
  loading: boolean;
  initialAssignmentId?: string | null;
  onConsumeInitialAssignment?: () => void;
  onRefresh: () => Promise<void>;
  onStartTutor: (opts: TutorLaunchContext) => void;
  timedQuizGuard?: WorkspaceTimedQuizGuardController;
}

type StatusFilter = "all" | "pending" | "submitted" | "graded";
type AutoSubmitPhase = TimedQuizAutoSubmitPhase;

export function shouldShowShortAnswerFormulaPreview(answer: string): boolean {
  const trimmed = answer.trim();
  if (!trimmed) return false;
  return trimmed.includes("$") || /\\[a-zA-Z]+/.test(trimmed);
}

function draftStorageKey(userId: string, assignmentId: string): string {
  return `triedu:draft:${userId}:${assignmentId}`;
}

export function StudentAssignmentsPanel({
  currentUserId,
  assignments,
  loading,
  initialAssignmentId,
  onConsumeInitialAssignment,
  onRefresh,
  onStartTutor,
  timedQuizGuard,
}: StudentAssignmentsPanelProps) {
  const { locale, t, pick } = useI18n();
  const isSandbox = useIsSandbox();
  const confirm = useConfirm();
  const agentActions = useOptionalGlobalAgentActions();
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [immersiveAnswering, setImmersiveAnswering] = useState(false);

  const [answerText, setAnswerText] = useState("");
  const [quizAnswers, setQuizAnswers] = useState<Record<string, string>>({});
  const [flaggedIds, setFlaggedIds] = useState<Record<string, boolean>>({});
  const [attachmentKey, setAttachmentKey] = useState<string | null>(null);
  const [attachmentSize, setAttachmentSize] = useState<number | null>(null);
  const [attachmentTouched, setAttachmentTouched] = useState(false);
  const [photoModalOpen, setPhotoModalOpen] = useState(false);

  // Timed quiz state (prefers workspace-level guard controller when mounted inside StudentWorkspace)
  const [localStartedAtMap, setLocalStartedAtMap] = useState<Record<string, string>>({});
  const [localDeadlineAtMap, setLocalDeadlineAtMap] = useState<Record<string, string>>({});
  const [localClockOffsetMs, setLocalClockOffsetMs] = useState<number>(0);
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());
  const [localRemainingSec, setLocalRemainingSec] = useState<number | null>(null);
  const [startingQuiz, setStartingQuiz] = useState(false);
  const [localAutoSubmitPhaseMap, setLocalAutoSubmitPhaseMap] = useState<
    Record<string, AutoSubmitPhase>
  >({});
  const localAutoSubmitPhaseRef = useRef<Record<string, AutoSubmitPhase>>({});
  const localSubmissionLockRef = useRef<TimedQuizSubmissionLock>(new TimedQuizSubmissionLock());
  const submissionLock = timedQuizGuard?.submissionLock ?? localSubmissionLockRef.current;

  const startedAtMap = timedQuizGuard?.startedAtMap ?? localStartedAtMap;
  const deadlineAtMap = timedQuizGuard?.deadlineAtMap ?? localDeadlineAtMap;
  const clockOffsetMs = timedQuizGuard?.clockOffsetMs ?? localClockOffsetMs;
  const autoSubmitPhaseMap = timedQuizGuard?.autoSubmitPhaseMap ?? localAutoSubmitPhaseMap;

  const setAutoSubmitPhase = useCallback(
    (assignmentId: string, phase: AutoSubmitPhase) => {
      if (timedQuizGuard) {
        timedQuizGuard.setAutoSubmitPhase(assignmentId, phase);
        return;
      }
      localAutoSubmitPhaseRef.current[assignmentId] = phase;
      setLocalAutoSubmitPhaseMap((prev) =>
        prev[assignmentId] === phase ? prev : { ...prev, [assignmentId]: phase },
      );
    },
    [timedQuizGuard],
  );
  const submittingRef = useRef(false);

  // Session-level original answer snapshots for returned assignments
  const [returnedSnapshots, setReturnedSnapshots] = useState<
    Record<string, ReturnedOriginalSnapshot>
  >({});

  const [uploading, setUploading] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [unsubmitting, setUnsubmitting] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const [activeFormulaQuestionId, setActiveFormulaQuestionId] = useState<string | null>(null);
  const [shortAnswerFormulaDrafts, setShortAnswerFormulaDrafts] = useState<Record<string, string>>(
    {},
  );
  const [showWrittenFormula, setShowWrittenFormula] = useState(false);
  const [writtenFormulaDraft, setWrittenFormulaDraft] = useState("");
  const [writtenViewMode, setWrittenViewMode] = useState<"edit" | "preview">("edit");
  const featureFlags = useFeatureFlags("student", currentUserId);
  const [stemDrawerOpen, setStemDrawerOpen] = useState(false);
  const writtenTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const writtenSelectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const shortAnswerInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const shortAnswerSelectionRef = useRef<Record<string, { start: number; end: number }>>({});
  const normalizedLocale = normalizeMathFormulaLocale(locale);

  const filtered = useMemo(
    () =>
      assignments.filter((a) => {
        if (filter === "all") return true;
        if (filter === "pending")
          return a.submissionStatus === "pending" || a.submissionStatus === "returned";
        if (filter === "submitted")
          return a.submissionStatus === "submitted" || a.submissionStatus === "late";
        return a.submissionStatus === "graded";
      }),
    [assignments, filter],
  );

  const effectiveSelected =
    filtered.find((a) => a.id === selectedId) ??
    assignments.find((a) => a.id === selectedId) ??
    filtered[0] ??
    null;

  const effectiveNowMs = nowTickMs + clockOffsetMs;
  const activeStartedAt = effectiveSelected
    ? (startedAtMap[effectiveSelected.id] ?? effectiveSelected.startedAt ?? null)
    : null;
  const activeDeadlineAt = effectiveSelected ? (deadlineAtMap[effectiveSelected.id] ?? null) : null;

  const policyEval = useMemo(
    () =>
      effectiveSelected
        ? evaluateStudentAssignmentPolicy(effectiveSelected, effectiveNowMs, {
            overrideStartedAt: activeStartedAt,
            overrideDeadlineAt: activeDeadlineAt,
          })
        : null,
    [effectiveSelected, effectiveNowMs, activeStartedAt, activeDeadlineAt],
  );

  const lateLockState = useMemo<StudentLateLockState>(
    () =>
      effectiveSelected
        ? evaluateStudentLateLockState(effectiveSelected, effectiveNowMs)
        : { isPastDue: false, isLocked: false, lockReason: null, graceDeadlineIso: null },
    [effectiveSelected, effectiveNowMs],
  );

  const selectedIdForLateTick = effectiveSelected?.id;
  const selectedStatusForLateTick = effectiveSelected?.status;
  const selectedSubStatusForLateTick = effectiveSelected?.submissionStatus;
  const selectedLatePolicyForTick = effectiveSelected?.latePolicy;
  const selectedTimeLimitForTick = effectiveSelected?.timeLimitMinutes;

  useEffect(() => {
    if (
      !selectedIdForLateTick ||
      selectedStatusForLateTick !== "published" ||
      selectedSubStatusForLateTick === "graded"
    ) {
      return;
    }
    const policy = selectedLatePolicyForTick ?? "allow";
    const needsTick =
      policy === "block" || policy === "window" || (selectedTimeLimitForTick ?? 0) > 0;
    if (!needsTick) return;
    setNowTickMs(Date.now());
    const timer = window.setInterval(() => {
      setNowTickMs(Date.now());
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [
    selectedIdForLateTick,
    selectedStatusForLateTick,
    selectedSubStatusForLateTick,
    selectedLatePolicyForTick,
    selectedTimeLimitForTick,
  ]);

  const renderLatePolicyBadge = (
    asg: Pick<
      StudentAssignmentDetail,
      "dueAt" | "latePolicy" | "lateWindowMinutes" | "lateDeductPercent"
    >,
    includeGraceDeadline = false,
  ) => {
    const label = formatLatePolicyBadgeText(asg, locale, { includeGraceDeadline });
    if (asg.latePolicy === "block") {
      return (
        <span className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-xs font-semibold text-rose-700">
          <Lock className="h-2.5 w-2.5" />
          {label}
        </span>
      );
    }
    if (asg.latePolicy === "window" && (asg.lateWindowMinutes ?? 0) > 0) {
      return (
        <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-xs font-semibold text-amber-800">
          <Clock className="h-2.5 w-2.5" />
          {label}
        </span>
      );
    }
    if (asg.latePolicy === "deduct" && (asg.lateDeductPercent ?? 0) > 0) {
      return (
        <span className="inline-flex items-center gap-1 rounded-md border border-orange-200 bg-orange-50 px-1.5 py-0.5 text-xs font-semibold text-orange-800">
          <AlertTriangle className="h-2.5 w-2.5" />
          {label}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
        {label}
      </span>
    );
  };

  const clearLocalDraft = useCallback(
    (assignmentId: string) => {
      try {
        window.localStorage.removeItem(draftStorageKey(currentUserId, assignmentId));
      } catch {
        // ignore storage errors
      }
      setDraftRestored(false);
      setDraftSavedAt(null);
    },
    [currentUserId],
  );

  const hydrateDraftFromAssignment = useCallback(
    (asg: StudentAssignmentDetail) => {
      setSelectedId(asg.id);
      let rawDraft: string | null = null;
      if (asg.submissionStatus !== "graded" && typeof window !== "undefined") {
        try {
          rawDraft = window.localStorage.getItem(draftStorageKey(currentUserId, asg.id));
        } catch {
          rawDraft = null;
        }
      }
      const hydrated = resolveDraftHydration(asg, rawDraft);
      setAnswerText(hydrated.answerText);
      setQuizAnswers(hydrated.quizAnswers);
      setAttachmentKey(hydrated.attachmentKey);
      setAttachmentSize(null);
      setAttachmentTouched(hydrated.attachmentTouched);
      setFlaggedIds(hydrated.flaggedIds);
      setDraftRestored(hydrated.restored);
      setDraftSavedAt(hydrated.draftSavedAt);
      setWrittenViewMode("edit");
      setStemDrawerOpen(false);
      writtenSelectionRef.current = {
        start: hydrated.answerText.length,
        end: hydrated.answerText.length,
      };
      setNotice(null);
      setError(null);

      if (asg.startedAt && !timedQuizGuard) {
        setLocalStartedAtMap((prev) => ({ ...prev, [asg.id]: asg.startedAt! }));
      }
      setActiveFormulaQuestionId(null);
      setShortAnswerFormulaDrafts({});
      shortAnswerSelectionRef.current = {};
      if (asg.submissionStatus === "returned") {
        setReturnedSnapshots((prev) => {
          if (prev[asg.id]) return prev;
          return {
            ...prev,
            [asg.id]: {
              content: asg.submissionContent || "",
              quizAnswers: buildServerQuizAnswerMap(asg),
              attachmentKey: asg.submissionAttachmentKey ?? null,
            },
          };
        });
      }
    },
    [currentUserId],
  );

  const isDirty = useMemo(() => {
    if (!effectiveSelected || selectedId !== effectiveSelected.id) return false;
    return isAssignmentDraftDirty({
      assignment: effectiveSelected,
      answerText,
      quizAnswers,
      attachmentKey,
      attachmentTouched,
      flaggedIds,
    });
  }, [
    effectiveSelected,
    selectedId,
    answerText,
    attachmentTouched,
    attachmentKey,
    quizAnswers,
    flaggedIds,
  ]);

  const latestSubmissionStateRef = useRef({
    currentUserId,
    effectiveSelected,
    selectedId,
    isDirty,
    answerText,
    quizAnswers,
    flaggedIds,
    attachmentKey,
    attachmentTouched,
  });

  useEffect(() => {
    latestSubmissionStateRef.current = {
      currentUserId,
      effectiveSelected,
      selectedId,
      isDirty,
      answerText,
      quizAnswers,
      flaggedIds,
      attachmentKey,
      attachmentTouched,
    };
  }, [
    currentUserId,
    effectiveSelected,
    selectedId,
    isDirty,
    answerText,
    quizAnswers,
    flaggedIds,
    attachmentKey,
    attachmentTouched,
  ]);

  const flushLocalDraftNow = useCallback(() => {
    const state = latestSubmissionStateRef.current;
    if (!state.effectiveSelected || state.selectedId !== state.effectiveSelected.id) return;
    if (state.effectiveSelected.submissionStatus === "graded") return;
    if (!state.isDirty || typeof window === "undefined") return;
    try {
      const payload: LocalDraftPayload = {
        answerText: state.answerText,
        quizAnswers: state.quizAnswers,
        attachmentKey: state.attachmentKey,
        flaggedIds: state.flaggedIds,
        savedAt: new Date().toISOString(),
      };
      window.localStorage.setItem(
        draftStorageKey(state.currentUserId, state.effectiveSelected.id),
        JSON.stringify(payload),
      );
      setDraftSavedAt(payload.savedAt);
    } catch {
      // Silently degrade on QuotaExceededError or private browsing
    }
  }, []);

  // 500ms debounced anti-loss draft auto-save to localStorage
  useEffect(() => {
    if (!effectiveSelected || selectedId !== effectiveSelected.id) return;
    if (effectiveSelected.submissionStatus === "graded") return;
    if (!isDirty) return;

    const timer = window.setTimeout(() => {
      flushLocalDraftNow();
    }, 500);

    return () => window.clearTimeout(timer);
  }, [
    effectiveSelected,
    selectedId,
    isDirty,
    answerText,
    quizAnswers,
    flaggedIds,
    attachmentKey,
    attachmentTouched,
    flushLocalDraftNow,
  ]);

  // 2.5s debounced lightweight cloud draft sync for cross-device recovery
  useEffect(() => {
    if (!effectiveSelected || selectedId !== effectiveSelected.id) return;
    if (effectiveSelected.submissionStatus === "graded") return;
    if (!isDirty) return;

    const assignmentId = effectiveSelected.id;
    const timer = window.setTimeout(() => {
      const state = latestSubmissionStateRef.current;
      if (!state.effectiveSelected || state.effectiveSelected.id !== assignmentId) return;
      if (state.effectiveSelected.submissionStatus === "graded" || !state.isDirty) return;
      void saveAssignmentDraft(
        assignmentId,
        buildCloudDraftPayload({
          answerText: state.answerText,
          quizAnswers: state.quizAnswers,
          attachmentKey: state.attachmentKey,
          flaggedIds: state.flaggedIds,
        }),
      )
        .then((res) => {
          if (res?.draftUpdatedAt) {
            setDraftSavedAt(res.draftUpdatedAt);
          }
        })
        .catch(() => {
          // Silently degrade; localStorage draft remains intact
        });
    }, 2500);

    return () => window.clearTimeout(timer);
  }, [
    effectiveSelected,
    selectedId,
    isDirty,
    answerText,
    quizAnswers,
    flaggedIds,
    attachmentKey,
    attachmentTouched,
  ]);

  // Synchronous flush on pagehide / visibilitychange (hidden) and beforeunload guard when dirty
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handlePageHide = () => {
      flushLocalDraftNow();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushLocalDraftNow();
      }
    };
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      const state = latestSubmissionStateRef.current;
      if (
        state.effectiveSelected &&
        state.effectiveSelected.submissionStatus !== "graded" &&
        state.isDirty
      ) {
        flushLocalDraftNow();
        e.preventDefault();
      }
    };

    window.addEventListener("pagehide", handlePageHide);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      flushLocalDraftNow();
      window.removeEventListener("pagehide", handlePageHide);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [flushLocalDraftNow]);

  // Register live in-memory draft provider so workspace cross-tab auto-submit reads latest edits
  useEffect(() => {
    if (!timedQuizGuard) return;
    timedQuizGuard.registerLiveDraftProvider((assignmentId: string): LiveDraftSnapshot | null => {
      const state = latestSubmissionStateRef.current;
      if (!state.effectiveSelected || state.selectedId !== assignmentId) {
        return null;
      }
      return {
        answerText: state.answerText,
        quizAnswers: state.quizAnswers,
        flaggedIds: state.flaggedIds,
        attachmentKey: state.attachmentKey,
        attachmentTouched: state.attachmentTouched,
      };
    });
    return () => {
      timedQuizGuard.registerLiveDraftProvider(null);
    };
  }, [timedQuizGuard]);

  // Sync server clock offset when running standalone (without workspace guard)
  useEffect(() => {
    if (timedQuizGuard || !effectiveSelected?.serverNow) return;
    const offset = computeClockOffsetMs(effectiveSelected.serverNow);
    if (offset !== null) {
      setLocalClockOffsetMs(offset);
    }
  }, [effectiveSelected?.id, effectiveSelected?.serverNow, timedQuizGuard]);

  // Handle deep-link from Overview / other panels
  useEffect(() => {
    if (!initialAssignmentId || assignments.length === 0) return;
    const target = assignments.find((a) => a.id === initialAssignmentId);
    if (target) {
      if (filter !== "all") {
        setFilter("all");
      }
      hydrateDraftFromAssignment(target);
    }
    onConsumeInitialAssignment?.();
  }, [initialAssignmentId, assignments, filter, hydrateDraftFromAssignment, onConsumeInitialAssignment]);

  // Auto-sync first assignment when list loads or selected assignment disappears
  useEffect(() => {
    if (!effectiveSelected) return;
    if (selectedId !== effectiveSelected.id) {
      hydrateDraftFromAssignment(effectiveSelected);
    }
  }, [effectiveSelected, selectedId, hydrateDraftFromAssignment]);

  async function selectAssignment(asg: StudentAssignmentDetail) {
    if (asg.id === selectedId) return;
    if (isDirty) {
      flushLocalDraftNow();
      const ok = await confirm({
        title: t.student.unsavedDraftTitle,
        description: t.student.unsavedDraftDesc,
      });
      if (!ok) return;
    }
    hydrateDraftFromAssignment(asg);
  }

  async function handleFilterChange(nextFilter: StatusFilter) {
    if (nextFilter === filter) return;
    if (isDirty) {
      flushLocalDraftNow();
      const ok = await confirm({
        title: t.student.unsavedDraftTitle,
        description: t.student.unsavedDraftDesc,
      });
      if (!ok) return;
    }
    setFilter(nextFilter);
  }

  const currentAttachmentKey =
    selectedId === effectiveSelected?.id || attachmentTouched
      ? attachmentKey
      : (effectiveSelected?.submissionAttachmentKey ?? null);

  const isImageAttachment = Boolean(
    currentAttachmentKey && IMAGE_EXT_REGEX.test(currentAttachmentKey),
  );

  async function handleUploadFile(file: File | null | undefined) {
    if (!effectiveSelected || !file) return;
    setError(null);
    setNotice(null);
    if (file.size > MAX_STUDENT_UPLOAD_BYTES) {
      setError(t.student.uploadFileTooLarge);
      return;
    }
    if (selectedId !== effectiveSelected.id) {
      hydrateDraftFromAssignment(effectiveSelected);
    }
    setUploading(true);
    try {
      const res = await uploadStorageFile({
        file,
        category: "homework",
        scopeId: effectiveSelected.id,
      });
      setAttachmentKey(res.object.key);
      setAttachmentSize(res.object.size ?? file.size);
      setAttachmentTouched(true);
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setUploading(false);
    }
  }

  function handleRemoveAttachment() {
    if (!effectiveSelected) return;
    if (selectedId !== effectiveSelected.id) {
      hydrateDraftFromAssignment(effectiveSelected);
    }
    setAttachmentKey(null);
    setAttachmentSize(null);
    setAttachmentTouched(true);
    setNotice(t.student.attachmentRemovedNotice);
  }

  async function handleSubmit() {
    if (
      !effectiveSelected ||
      submitting ||
      submittingRef.current ||
      quizLockedBeforeStart ||
      !(policyEval?.canSubmit ?? !lateLockState.isLocked)
    ) {
      return;
    }
    setNotice(null);
    setError(null);

    const finalContent =
      selectedId === effectiveSelected.id
        ? answerText.trim()
        : (effectiveSelected.submissionContent || "").trim();

    const structured: QuizAnswerItem[] = effectiveSelected.questions
      .map((q) => ({ questionId: q.id, answer: (quizAnswers[q.id] ?? "").trim() }))
      .filter((item) => item.answer.length > 0);

    const finalAttachmentKey = attachmentTouched
      ? attachmentKey
      : (effectiveSelected.submissionAttachmentKey ?? null);

    // Block completely empty submissions
    if (!finalContent && structured.length === 0 && !finalAttachmentKey) {
      setError(t.student.emptySubmitError);
      return;
    }

    // Confirm before clearing previously submitted written text
    const hadPreviousText = (effectiveSelected.submissionContent || "").trim().length > 0;
    if (
      effectiveSelected.submissionStatus !== "pending" &&
      hadPreviousText &&
      finalContent.length === 0
    ) {
      const ok = await confirm({
        title: t.student.clearResubmitTitle,
        description: t.student.clearResubmitDesc,
        variant: "danger",
      });
      if (!ok) return;
    }

    if (!submissionLock.tryAcquire(effectiveSelected.id)) {
      return;
    }

    const flaggedList = Object.keys(flaggedIds).filter((k) => flaggedIds[k]);
    submittingRef.current = true;
    setAutoSubmitPhase(effectiveSelected.id, "submitting");
    timedQuizGuard?.clearAutoSubmitError(effectiveSelected.id);
    setSubmitting(true);
    try {
      await submitStudentAssignment(effectiveSelected.id, {
        content: finalContent,
        quizAnswers: structured,
        attachmentKey: attachmentTouched
          ? attachmentKey
          : (effectiveSelected.submissionAttachmentKey ?? undefined),
        flaggedQuestionIds: flaggedList,
      });
      clearLocalDraft(effectiveSelected.id);
      setAttachmentTouched(false);
      setAutoSubmitPhase(effectiveSelected.id, "submitted");
      setNotice(t.student.submitSuccess);
      await onRefresh();
    } catch (err) {
      setAutoSubmitPhase(effectiveSelected.id, isTimedQuiz && remainingSec === 0 ? "failed" : "idle");
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      submissionLock.release(effectiveSelected.id);
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  async function handleStartTimedQuiz() {
    if (!effectiveSelected || startingQuiz || !(policyEval?.canStart ?? !lateLockState.isLocked)) {
      return;
    }
    setStartingQuiz(true);
    setError(null);
    try {
      const res = await startStudentAssignment(effectiveSelected.id);
      if (timedQuizGuard) {
        timedQuizGuard.registerStartedAttempt({
          assignmentId: effectiveSelected.id,
          startedAt: res.startedAt,
          deadlineAt: res.deadlineAt,
          serverNow: res.serverNow,
        });
      } else {
        setLocalStartedAtMap((prev) => ({ ...prev, [effectiveSelected.id]: res.startedAt }));
        if (res.deadlineAt) {
          setLocalDeadlineAtMap((prev) => ({ ...prev, [effectiveSelected.id]: res.deadlineAt! }));
        }
        const nextOffset = computeClockOffsetMs(res.serverNow);
        if (nextOffset !== null) {
          setLocalClockOffsetMs(nextOffset);
        }
        const deadlineMs = computeDeadlineMs(
          res.startedAt,
          effectiveSelected.timeLimitMinutes ?? 0,
          res.deadlineAt,
        );
        if (deadlineMs !== null) {
          setLocalRemainingSec(computeRemainingSeconds(deadlineMs, nextOffset ?? clockOffsetMs));
        }
      }
      await onRefresh();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setStartingQuiz(false);
    }
  }

  // Server-synced countdown timer for timed quizzes (delegated to workspace guard when available)
  const isTimedQuiz = Boolean(
    effectiveSelected &&
      effectiveSelected.timeLimitMinutes &&
      effectiveSelected.timeLimitMinutes > 0 &&
      effectiveSelected.submissionStatus !== "graded" &&
      effectiveSelected.submissionStatus !== "submitted" &&
      effectiveSelected.submissionStatus !== "late",
  );
  const quizLockedBeforeStart = Boolean(isTimedQuiz && !activeStartedAt);
  // 限时测验已开考且尚未提交时，激活前后端双端考中 AI 锁定
  const isTimedQuizInProgress = Boolean(isTimedQuiz && Boolean(activeStartedAt));

  useEffect(() => {
    if (isTimedQuizInProgress) {
      setImmersiveAnswering(true);
    }
  }, [isTimedQuizInProgress]);
  const workspaceActiveEntry =
    timedQuizGuard && effectiveSelected
      ? (timedQuizGuard.activeQuizzes.find((entry) => entry.assignment.id === effectiveSelected.id) ??
        null)
      : null;
  const remainingSec = timedQuizGuard ? (workspaceActiveEntry?.remainingSec ?? null) : localRemainingSec;
  const workspaceAutoSubmitError =
    timedQuizGuard && effectiveSelected
      ? (timedQuizGuard.autoSubmitErrorMap[effectiveSelected.id] ?? null)
      : null;

  useEffect(() => {
    // When workspace guard is present, StudentWorkspace owns global examLockState across all tabs
    if (timedQuizGuard || !agentActions) return;
    if (isTimedQuizInProgress && effectiveSelected) {
      agentActions.setExamLockState({
        locked: true,
        assignmentId: effectiveSelected.id,
        assignmentTitle: pick(effectiveSelected.titleZh, effectiveSelected.titleEn),
      });
    } else {
      agentActions.setExamLockState({ locked: false });
    }
  }, [agentActions, effectiveSelected, isTimedQuizInProgress, pick, timedQuizGuard]);

  useEffect(() => {
    if (timedQuizGuard) return;
    return () => {
      agentActions?.setExamLockState({ locked: false });
    };
  }, [agentActions, timedQuizGuard]);

  const executeAutoSubmit = useCallback(
    async (assignmentId: string, options?: { manualRetry?: boolean }) => {
      if (timedQuizGuard) {
        await timedQuizGuard.triggerAutoSubmit(assignmentId, options);
        return;
      }
      if (submittingRef.current) return;
      const currentPhase = localAutoSubmitPhaseRef.current[assignmentId] ?? "idle";
      if (options?.manualRetry) {
        if (currentPhase !== "failed" && currentPhase !== "idle") return;
      } else if (currentPhase !== "idle") {
        return;
      }

      const state = latestSubmissionStateRef.current;
      const target = state.effectiveSelected;
      if (!target || target.id !== assignmentId) return;
      if (
        target.submissionStatus === "graded" ||
        target.submissionStatus === "submitted" ||
        target.submissionStatus === "late"
      ) {
        setAutoSubmitPhase(assignmentId, "submitted");
        return;
      }

      if (!submissionLock.tryAcquire(assignmentId)) {
        return;
      }

      submittingRef.current = true;
      setAutoSubmitPhase(assignmentId, "submitting");
      setSubmitting(true);
      setError(null);
      try {
        const payload = buildAutoSubmitPayload({
          assignment: target,
          answerText:
            state.selectedId === assignmentId ? state.answerText : target.submissionContent || "",
          quizAnswers: state.quizAnswers,
          flaggedIds: state.flaggedIds,
          attachmentKey: state.attachmentKey,
          attachmentTouched: state.attachmentTouched,
        });
        await submitStudentAssignment(assignmentId, payload);
        clearLocalDraft(assignmentId);
        setAttachmentTouched(false);
        setAutoSubmitPhase(assignmentId, "submitted");
        setNotice(
          locale === "en"
            ? "Time expired — quiz auto-submitted."
            : "限时测验倒计时结束，系统已自动交卷。",
        );
        await onRefresh();
      } catch (err) {
        if (isNonRetryableAutoSubmitError(err)) {
          setAutoSubmitPhase(assignmentId, "submitted");
          await onRefresh();
        } else {
          // Stay in explicit "failed" phase so 1s interval NEVER re-triggers automatically
          setAutoSubmitPhase(assignmentId, "failed");
          setError(
            locale === "en"
              ? `Auto-submit failed (${getLocalizedErrorMessage(err, t)}). Your local draft is preserved — click "Retry Submit" to submit again.`
              : `自动交卷失败（${getLocalizedErrorMessage(err, t)}），本地草稿已保留，请点击“重新交卷”重试。`,
          );
        }
      } finally {
        submissionLock.release(assignmentId);
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [clearLocalDraft, locale, onRefresh, setAutoSubmitPhase, submissionLock, t, timedQuizGuard],
  );

  const activeAssignmentId = effectiveSelected?.id ?? null;
  const activeTimeLimitMinutes = effectiveSelected?.timeLimitMinutes ?? null;

  useEffect(() => {
    if (timedQuizGuard) return;
    if (!isTimedQuiz || !activeStartedAt || !activeAssignmentId || !activeTimeLimitMinutes) {
      setLocalRemainingSec(null);
      return;
    }
    const deadlineMs = computeDeadlineMs(activeStartedAt, activeTimeLimitMinutes, activeDeadlineAt);
    if (deadlineMs === null) {
      setLocalRemainingSec(null);
      return;
    }
    const tick = () => {
      const rem = computeRemainingSeconds(deadlineMs, clockOffsetMs);
      setLocalRemainingSec(rem);
      const phase = localAutoSubmitPhaseRef.current[activeAssignmentId] ?? "idle";
      if (rem === 0 && phase === "idle" && !submittingRef.current) {
        void executeAutoSubmit(activeAssignmentId);
      }
    };
    tick();
    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [
    activeAssignmentId,
    activeDeadlineAt,
    activeStartedAt,
    activeTimeLimitMinutes,
    clockOffsetMs,
    executeAutoSubmit,
    isTimedQuiz,
    timedQuizGuard,
  ]);

  function syncWrittenSelection(el: HTMLTextAreaElement | null) {
    if (!el) return;
    writtenSelectionRef.current = {
      start: el.selectionStart ?? el.value.length,
      end: el.selectionEnd ?? el.value.length,
    };
  }

  function insertIntoWrittenAnswer(
    snippet: string,
    options: { block?: boolean; padInlineSpace?: boolean } = {},
  ) {
    if (!effectiveSelected) return;
    const baseText =
      selectedId === effectiveSelected.id ? answerText : effectiveSelected.submissionContent || "";
    if (selectedId !== effectiveSelected.id) {
      hydrateDraftFromAssignment(effectiveSelected);
    }
    const { start, end } = writtenSelectionRef.current;
    const { nextValue, nextCursor } = insertTextAtCursor(baseText, snippet, start, end, options);
    setAnswerText(nextValue);
    writtenSelectionRef.current = { start: nextCursor, end: nextCursor };
    if (writtenViewMode !== "edit") {
      setWrittenViewMode("edit");
    }
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        const el = writtenTextareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      });
    }
  }

  function syncShortAnswerSelection(questionId: string, el: HTMLInputElement | null) {
    if (!el) return;
    shortAnswerSelectionRef.current[questionId] = {
      start: el.selectionStart ?? el.value.length,
      end: el.selectionEnd ?? el.value.length,
    };
  }

  function insertIntoShortAnswer(questionId: string, snippet: string) {
    if (!effectiveSelected) return;
    const baseText =
      selectedId === effectiveSelected.id
        ? (quizAnswers[questionId] ?? "")
        : (effectiveSelected.quizAnswers.find((a) => a.questionId === questionId)?.answer ?? "");
    if (selectedId !== effectiveSelected.id) {
      hydrateDraftFromAssignment(effectiveSelected);
    }
    const selection = shortAnswerSelectionRef.current[questionId] ?? {
      start: baseText.length,
      end: baseText.length,
    };
    const { nextValue, nextCursor } = insertTextAtCursor(
      baseText,
      snippet,
      selection.start,
      selection.end,
      { padInlineSpace: true },
    );
    setQuizAnswers((prev) => ({ ...prev, [questionId]: nextValue }));
    shortAnswerSelectionRef.current[questionId] = { start: nextCursor, end: nextCursor };
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        const el = shortAnswerInputRefs.current[questionId];
        if (!el) return;
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      });
    }
  }

  async function handleHomeworkPhotoConfirmed(result: ProcessedPhotoResult) {
    setPhotoModalOpen(false);
    await handleUploadFile(result.file);
  }

  function toggleMultiChoiceOption(questionId: string, optionLabel: string) {
    const current = (quizAnswers[questionId] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const exists = current.includes(optionLabel);
    const next = exists
      ? current.filter((item) => item !== optionLabel)
      : [...current, optionLabel].sort();
    setQuizAnswers((prev) => ({ ...prev, [questionId]: next.join(",") }));
  }

  async function handleUnsubmit() {
    if (
      !effectiveSelected ||
      unsubmitting ||
      !(policyEval?.canUnsubmit ?? !lateLockState.isLocked)
    ) {
      return;
    }
    const ok = await confirm({
      title: t.loop7.unsubmitTitle,
      description: t.loop7.unsubmitDesc,
      variant: "danger",
    });
    if (!ok) return;
    setUnsubmitting(true);
    setNotice(null);
    setError(null);
    try {
      await unsubmitStudentAssignment(effectiveSelected.id);
      setAutoSubmitPhase(effectiveSelected.id, "idle");
      setNotice(t.loop7.unsubmitSuccess);
      await onRefresh();
    } catch (err) {
      const code =
        err && typeof err === "object" && "code" in err
          ? String((err as { code?: unknown }).code ?? "")
          : "";
      if (code === "TIMED_QUIZ_EXPIRED") {
        setError(
          formatLatePolicyLockMessage("timed_quiz_expired", effectiveSelected, locale, "unsubmit"),
        );
      } else if (code === "ASSIGNMENT_CLOSED") {
        setError(formatLatePolicyLockMessage("closed", effectiveSelected, locale, "unsubmit"));
      } else {
        setError(getLocalizedErrorMessage(err, t));
      }
    } finally {
      setUnsubmitting(false);
    }
  }

  async function handleImportMistake(submissionId: string, questionId?: string) {
    const key = questionId ? `${submissionId}:${questionId}` : submissionId;
    setImportingKey(key);
    setNotice(null);
    setError(null);
    try {
      const res = await importMistakeFromSubmission({
        submissionId,
        questionId,
      });
      const created = res.createdCount ?? res.importedCount ?? 0;
      if (res.alreadyImported) {
        setNotice(t.student.importDuplicateNotice);
      } else if (created === 0 && (res.skippedCorrectCount ?? 0) > 0) {
        setNotice(
          locale === "en"
            ? "All objective questions were answered correctly — no mistakes to import."
            : "本次测验的客观题已全部答对，无需导入错题本。",
        );
      } else if (created > 1) {
        setNotice(t.student.importSplitNotice.replace("{count}", String(created)));
      } else {
        setNotice(t.student.addedToMistakesNotice);
      }
      await onRefresh();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setImportingKey(null);
    }
  }

  const badgeFor = (
    status: StudentAssignmentDetail["submissionStatus"],
    pendingRelease?: boolean,
  ): { label: string; tone: "red" | "green" | "blue" | "amber" | "ink" } => {
    if (pendingRelease) {
      return { label: "成绩待发布", tone: "amber" };
    }
    if (status === "graded") {
      return { label: t.common.submissionGraded, tone: "green" };
    }
    if (status === "submitted") {
      return { label: t.common.submissionSubmitted, tone: "blue" };
    }
    if (status === "late") {
      return { label: t.common.submissionLate, tone: "red" };
    }
    if (status === "returned") {
      return { label: t.loop7.submissionReturned, tone: "red" };
    }
    return { label: t.common.submissionPending, tone: "amber" };
  };

  const isImmersiveView = Boolean(immersiveAnswering && effectiveSelected);

  return (
    <div className="space-y-5">
      {/* Immersive Answering Top Strip */}
      {isImmersiveView && effectiveSelected && (
        <Paper
          variant="plain"
          elevation="slip"
          data-testid="student-assignment-focus-view"
          className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2.5 px-4 py-2.5"
        >
          <button
            type="button"
            data-testid="student-assignment-exit-focus-btn"
            onClick={() => setImmersiveAnswering(false)}
            className="ll-pressable inline-flex items-center gap-1.5 rounded-lg border border-[var(--ll-border-strong)] bg-[var(--ll-paper-2)] px-3 py-1.5 text-xs font-semibold text-[var(--ll-ink)] transition hover:bg-[var(--surface-hover)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {locale === "en" ? "Back to Assignment List" : "返回作业列表"}
          </button>
          <div className="min-w-0 flex-1 truncate text-right text-xs text-[var(--ll-ink-soft)]">
            <span className="font-semibold text-[var(--ll-ink)]">
              {pick(effectiveSelected.titleZh, effectiveSelected.titleEn)}
            </span>
            <span className="ml-2 text-xs text-[var(--ll-ink-muted)]">
              {pick(effectiveSelected.courseNameZh, effectiveSelected.courseNameEn)}
            </span>
          </div>
        </Paper>
      )}

      {/* Filter Bar (hidden during immersive answering) */}
      {!isImmersiveView && (
      <Paper
        variant="plain"
        elevation="slip"
        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
      >
        <div className="flex items-center gap-2">
          <ClipboardCheck className="h-4 w-4 text-[var(--ll-pen)]" />
          <h2 className="text-sm font-bold text-[var(--ll-ink)]">{t.student.homeworkTitle}</h2>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["all", t.student.filterAll],
              ["pending", t.student.filterPending],
              ["submitted", t.student.filterSubmitted],
              ["graded", t.student.filterGraded],
            ] as const
          ).map(([key, label]) => (
            <FolderTab
              key={key}
              active={filter === key}
              onClick={() => void handleFilterChange(key)}
            >
              {label}
            </FolderTab>
          ))}
        </div>
      </Paper>
      )}

      {loading && assignments.length === 0 ? (
        <div className="space-y-4">
          <SplitWorkbenchSkeleton />
          <InlineContextualAgentBar
            slotId="student-assignment-ai"
            role="student"
            compact
            socraticGuardrail
            title={
              locale === "en"
                ? "In-Place Socratic Thinking Hints"
                : "原位苏格拉底引导 · 分步解题思路提示"
            }
            subtitle={
              locale === "en"
                ? "Ask for step-by-step thinking scaffolds or self-check questions anytime — answers are never spoiled."
                : "随时在这里获取分步解题思路提示与自查提问，绝不直接给答案"
            }
            actions={[
              {
                id: "study-scaffold",
                label: locale === "en" ? "Problem-Solving Scaffold" : "通用审题与拆解思路",
                prompt:
                  locale === "en"
                    ? "Share a concise 3-step Socratic scaffold for breaking down tricky math or science homework problems without spoiling answers."
                    : "请给我一套 3 步通用的审题与条件拆解思路，帮我在做作业遇到难题时独立理清切入点。",
              },
              {
                id: "self-check-habit",
                label: locale === "en" ? "Pre-Submit Self-Check" : "交卷前自查清单",
                prompt:
                  locale === "en"
                    ? "Give me a quick 3-item checklist to verify my answers before submitting homework or a quiz."
                    : "请给我一份简明实用的作业与测验提交前 3 步自查清单，帮我减少粗心失分。",
              },
            ]}
            testId="student-assignment-inline-ai"
          />
        </div>
      ) : filtered.length === 0 ? (
        <div className="space-y-4">
          <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-6 text-sm text-[var(--ink-muted)]">
            {t.common.noData}
          </div>
          <InlineContextualAgentBar
            slotId="student-assignment-ai"
            role="student"
            compact
            socraticGuardrail
            title={
              locale === "en"
                ? "In-Place Socratic Thinking Hints"
                : "原位苏格拉底引导 · 自主练习与解题思路"
            }
            subtitle={
              locale === "en"
                ? "No assignments in this view yet — ask for a quick warm-up problem or step-by-step study guide right here."
                : "当前列表暂无作业任务，也可以直接在这里获取自主巩固思路或启发式自测题"
            }
            actions={[
              {
                id: "warmup-practice",
                label: locale === "en" ? "1-Question Warm-Up" : "来一道启发式热身题",
                prompt:
                  locale === "en"
                    ? "I currently have no pending assignments. Give me 1 short warm-up problem with a Socratic starting hint (no direct answer)."
                    : "我当前没有待完成作业，请给我出一道简短的综合思维热身题，只给第一步启发提示，不要直接给答案。",
              },
              {
                id: "study-scaffold",
                label: locale === "en" ? "Problem-Solving Scaffold" : "通用审题与拆解思路",
                prompt:
                  locale === "en"
                    ? "Share a concise 3-step Socratic scaffold for breaking down tricky homework problems independently."
                    : "请给我一套 3 步通用的审题与已知条件拆解思路，帮我提升独立解题能力。",
              },
              {
                id: "self-check-habit",
                label: locale === "en" ? "Pre-Submit Self-Check" : "交卷前自查清单",
                prompt:
                  locale === "en"
                    ? "Give me a quick 3-item checklist to verify my work before submitting assignments."
                    : "请给我一份简明实用的作业提交前 3 步自查清单，帮我排查常见易错点。",
              },
            ]}
            testId="student-assignment-inline-ai"
          />
        </div>
      ) : (
        <ContentFadeIn className={isImmersiveView ? "mx-auto max-w-3xl" : "grid gap-6 lg:grid-cols-12"}>
          {/* Left List (hidden during immersive answering) */}
          {!isImmersiveView && (
          <div className="space-y-3 lg:col-span-5">
            {filtered.map((asg) => {
              const badge = badgeFor(
                asg.submissionStatus,
                isGradePendingReleaseForViewer(asg),
              );
              const isSelected = effectiveSelected?.id === asg.id;
              const ribbonTone =
                asg.submissionStatus === "graded"
                  ? "green"
                  : asg.submissionStatus === "returned" || asg.submissionStatus === "late" || asg.isOverdue
                    ? "red"
                    : asg.submissionStatus === "submitted"
                      ? "pen"
                      : "amber";
              return (
                <IndexCard
                  key={asg.id}
                  ribbon={ribbonTone}
                  ruled={false}
                  role="button"
                  tabIndex={0}
                  onClick={() => void selectAssignment(asg)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void selectAssignment(asg);
                    }
                  }}
                  className={`ll-pressable w-full cursor-pointer text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] ${
                    isSelected
                      ? "border-[var(--ll-pen)] ring-1 ring-[var(--ll-pen)]/30"
                      : "hover:border-[var(--ll-pen)]/60"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md border border-[var(--ll-border)] bg-[var(--ll-paper-2)] px-2 py-0.5 text-xs font-medium text-[var(--ll-ink-soft)]">
                          {asg.assignmentType === "quiz"
                            ? t.student.quizBadge
                            : t.student.homeworkBadge}
                        </span>
                        {asg.isOverdue && (
                          <Stamp tone="red">{t.student.overdueBadge}</Stamp>
                        )}
                        {(asg.importedMistakeCount ?? 0) > 0 && (
                          <Stamp tone="amber">{t.student.alreadyImportedBadge}</Stamp>
                        )}
                      </div>
                      <h3 className="mt-1.5 truncate text-sm font-bold text-[var(--ll-ink)]">
                        {pick(asg.titleZh, asg.titleEn)}
                      </h3>
                      <p className="text-xs font-medium text-[var(--ll-pen)]">
                        {pick(asg.courseNameZh, asg.courseNameEn)}
                      </p>
                      {(asg.textbookTitle ||
                        asg.chapterTitle ||
                        (asg.knowledgePoints?.length ?? 0) > 0) && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1">
                          {(asg.textbookTitle || asg.chapterTitle) && (
                            <span className="max-w-full truncate rounded-md border border-[var(--ll-border-subtle)] bg-[var(--ll-pen-soft)] px-2 py-0.5 text-xs font-medium text-[var(--ll-pen)]">
                              {[
                                asg.textbookTitle
                                  ? pick(asg.textbookTitle, asg.textbookTitleEn)
                                  : null,
                                asg.chapterTitle
                                  ? pick(asg.chapterTitle, asg.chapterTitleEn)
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          )}
                          {(asg.knowledgePoints ?? []).slice(0, 2).map((kp) => (
                            <span
                              key={kp}
                              className="rounded-md bg-[var(--ll-paper-2)] px-1.5 py-0.5 text-xs font-medium text-[var(--ll-ink-soft)]"
                            >
                              {kp}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <Stamp tone={badge.tone} className="shrink-0">
                      {badge.label}
                    </Stamp>
                  </div>
                  <DividerRule className="my-2.5" />
                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs text-[var(--ll-ink-muted)] tabular-nums">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>
                        {t.common.dueDate}: {formatStudentDueDateTime(asg.dueAt, locale)}
                      </span>
                      {asg.status === "closed" && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-[var(--ll-border)] bg-[var(--ll-paper-2)] px-1.5 py-0.5 text-xs font-semibold text-[var(--ll-ink-soft)]">
                          <Lock className="h-2.5 w-2.5" />
                          {locale === "en" ? "Closed" : "已关闭"}
                        </span>
                      )}
                      {renderLatePolicyBadge(asg)}
                      {(() => {
                        const lateLabels = formatLateSubmissionStatusLabels(asg, locale);
                        return (
                          <>
                            {lateLabels.lateLabel && asg.submissionStatus !== "pending" && (
                              <Stamp tone="red">{lateLabels.lateLabel}</Stamp>
                            )}
                            {lateLabels.penaltyLabel && (
                              <Stamp tone="amber">{lateLabels.penaltyLabel}</Stamp>
                            )}
                          </>
                        );
                      })()}
                    </div>
                    {typeof asg.score === "number" ? (
                      <Stamp tone="red" className="tabular-nums">
                        {t.common.score}: {asg.score}/{asg.maxScore}
                      </Stamp>
                    ) : (
                      <span>
                        {t.common.maxScore}: {asg.maxScore}
                      </span>
                    )}
                  </div>
                </IndexCard>
              );
            })}
          </div>
          )}

          {/* Right Detail & Submission Panel (Looseleaf Single-Column Exam Sheet) */}
          {effectiveSelected && (
            <Paper
              variant="plain"
              elevation="paper"
              punchedMargin={isImmersiveView}
              className={`p-5 sm:p-6 ${isImmersiveView ? "" : "lg:col-span-7"}`}
            >
              {effectiveSelected.submissionStatus === "returned" && (
                <div className="mb-4 rounded-xl border border-orange-200 bg-orange-50 p-3.5 text-xs text-orange-900">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold">
                      <AlertTriangle className="h-4 w-4 text-orange-600" />
                      {t.loop7.returnedBannerTitle}
                    </span>
                    {(effectiveSelected.revisionCount ?? 0) > 0 && (
                      <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-semibold text-orange-800">
                        {t.loop7.returnedRevisionCount.replace(
                          "{count}",
                          String(effectiveSelected.revisionCount),
                        )}
                      </span>
                    )}
                  </div>
                  {effectiveSelected.returnReason && (
                    <p className="mt-1.5 whitespace-pre-wrap rounded-lg bg-[var(--surface-card)]/80 p-2.5 text-orange-950">
                      {effectiveSelected.returnReason}
                    </p>
                  )}
                  {returnedSnapshots[effectiveSelected.id] &&
                    (returnedSnapshots[effectiveSelected.id].content.trim().length > 0 ||
                      Object.keys(returnedSnapshots[effectiveSelected.id].quizAnswers).length > 0 ||
                      Boolean(returnedSnapshots[effectiveSelected.id].attachmentKey)) && (
                      <details className="mt-2.5 rounded-lg border border-orange-200/80 bg-[var(--surface-card)]/85 px-3 py-2 text-xs text-[var(--ink-secondary)]">
                        <summary className="flex cursor-pointer list-none items-center justify-between font-semibold text-orange-900">
                          <span>
                            {locale === "en"
                              ? "View original answer before this session"
                              : "查看本次打开前原答案"}
                          </span>
                          <ChevronDown className="h-3.5 w-3.5 text-orange-600" />
                        </summary>
                        <div className="mt-2 space-y-2 border-t border-orange-100 pt-2">
                          {effectiveSelected.questions.length > 0 &&
                            Object.keys(returnedSnapshots[effectiveSelected.id].quizAnswers)
                              .length > 0 && (
                              <div className="space-y-1">
                                {effectiveSelected.questions.map((q, qIdx) => {
                                  const origAns =
                                    returnedSnapshots[effectiveSelected.id].quizAnswers[q.id];
                                  if (!origAns) return null;
                                  return (
                                    <div
                                      key={`orig-${q.id}`}
                                      className="rounded-md bg-orange-50/60 px-2.5 py-1.5 text-xs"
                                    >
                                      <span className="font-semibold text-[var(--ink-secondary)]">
                                        {locale === "en" ? `Q${qIdx + 1}: ` : `第 ${qIdx + 1} 题：`}
                                      </span>
                                      <div className="mt-1 text-[var(--ink-primary)]">
                                        <RichContentRenderer content={origAns} compact />
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          {returnedSnapshots[effectiveSelected.id].content.trim().length > 0 && (
                            <div>
                              <p className="text-xs font-semibold text-[var(--ink-secondary)]">
                                {locale === "en" ? "Original written response:" : "原书面作答："}
                              </p>
                              <div className="mt-1 rounded-md bg-[var(--surface-muted)] p-2 text-[var(--ink-primary)]">
                                <RichContentRenderer
                                  content={returnedSnapshots[effectiveSelected.id].content}
                                />
                              </div>
                            </div>
                          )}
                          {returnedSnapshots[effectiveSelected.id].attachmentKey && (
                            <p className="text-xs text-[var(--ink-secondary)]">
                              <span className="font-semibold">
                                {locale === "en" ? "Original attachment: " : "原提交附件："}
                              </span>
                              {returnedSnapshots[effectiveSelected.id].attachmentKey!.split("/").pop()}
                            </p>
                          )}
                        </div>
                      </details>
                    )}
                </div>
              )}

              {draftRestored && effectiveSelected.submissionStatus !== "graded" && (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2 text-xs text-sky-900">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Save className="h-3.5 w-3.5 text-sky-600" />
                    {t.loop7.draftRestoredBanner}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      clearLocalDraft(effectiveSelected.id);
                      setAnswerText(effectiveSelected.submissionContent || "");
                      setQuizAnswers(buildServerQuizAnswerMap(effectiveSelected));
                      setAttachmentKey(effectiveSelected.submissionAttachmentKey ?? null);
                      setAttachmentSize(null);
                      setAttachmentTouched(false);
                      setFlaggedIds(buildServerFlaggedMap(effectiveSelected.flaggedQuestionIds));
                    }}
                    className="rounded-lg border border-sky-200 bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-sky-700 hover:bg-sky-100"
                  >
                    {t.loop7.draftClearBtn}
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--surface-border-subtle)] pb-4">
                <div className="min-w-0 flex-1">
                  <span className="text-xs font-semibold text-emerald-700">
                    {pick(effectiveSelected.courseNameZh, effectiveSelected.courseNameEn)} ·{" "}
                    {pick(effectiveSelected.className, effectiveSelected.classNameEn)}
                  </span>
                  <h3 className="mt-1 text-lg font-bold text-[var(--ink-primary)]">
                    {pick(effectiveSelected.titleZh, effectiveSelected.titleEn)}
                  </h3>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-[var(--ink-muted)] tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                      {t.common.dueDate}: {formatStudentDueDateTime(effectiveSelected.dueAt, locale)}
                    </span>
                    {effectiveSelected.status === "closed" && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs font-semibold text-[var(--ink-secondary)]">
                        <Lock className="h-2.5 w-2.5" />
                        {locale === "en" ? "Closed" : "已关闭"}
                      </span>
                    )}
                    {renderLatePolicyBadge(effectiveSelected, true)}
                    {(() => {
                      const lateLabels = formatLateSubmissionStatusLabels(effectiveSelected, locale);
                      return (
                        <>
                          {lateLabels.lateLabel &&
                            effectiveSelected.submissionStatus !== "pending" && (
                              <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-700">
                                {lateLabels.lateLabel}
                              </span>
                            )}
                          {lateLabels.penaltyLabel && (
                            <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-semibold text-orange-800">
                              {lateLabels.penaltyLabel}
                            </span>
                          )}
                        </>
                      );
                    })()}
                  </div>
                  {(effectiveSelected.textbookTitle ||
                    effectiveSelected.chapterTitle ||
                    (effectiveSelected.knowledgePoints?.length ?? 0) > 0) && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {(effectiveSelected.textbookTitle || effectiveSelected.chapterTitle) && (
                        <span className="inline-flex items-center rounded-md bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-800">
                          {[
                            effectiveSelected.textbookTitle
                              ? pick(
                                  effectiveSelected.textbookTitle,
                                  effectiveSelected.textbookTitleEn,
                                )
                              : null,
                            effectiveSelected.chapterTitle
                              ? pick(
                                  effectiveSelected.chapterTitle,
                                  effectiveSelected.chapterTitleEn,
                                )
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      )}
                      {(effectiveSelected.knowledgePoints ?? []).map((kp) => (
                        <span
                          key={kp}
                          className="rounded-md bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)]"
                        >
                          {kp}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="mt-1.5 text-sm text-[var(--ink-secondary)]">
                    <RichContentRenderer
                      content={pick(
                        effectiveSelected.descriptionZh,
                        effectiveSelected.descriptionEn,
                      )}
                      compact
                    />
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {!isImmersiveView && (
                    <button
                      type="button"
                      data-testid="student-assignment-enter-focus-btn"
                      onClick={() => setImmersiveAnswering(true)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                      {locale === "en" ? "Focus Mode" : "专注作答"}
                    </button>
                  )}
                  {isTimedQuizInProgress ? (
                    <Stamp
                      tone="red"
                      data-testid="timed-quiz-ai-locked-banner"
                      className="shrink-0 py-1.5 px-3"
                    >
                      <Lock className="h-3.5 w-3.5 shrink-0" />
                      {locale === "en"
                        ? "Timed quiz in progress — AI locked"
                        : "限时测验进行中，AI 助手已锁定"}
                    </Stamp>
                  ) : (
                    <button
                      type="button"
                      data-testid="assignment-ask-tutor-btn"
                      onClick={() =>
                        onStartTutor({
                          subject: pick(effectiveSelected.courseNameZh, effectiveSelected.courseNameEn),
                          assignmentId: effectiveSelected.id,
                          textbookId: effectiveSelected.textbookId ?? undefined,
                          chapterId: effectiveSelected.chapterId ?? undefined,
                        })
                      }
                      className="ll-pressable inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--ll-border-strong)] bg-[var(--ll-pen-soft)] px-3 py-2 text-xs font-semibold text-[var(--ll-pen)] hover:opacity-90"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {t.student.askTutorBtn}
                    </button>
                  )}
                </div>
              </div>

              {effectiveSelected.attachmentKey && (
                <div className="mt-3">
                  <a
                    href={buildStorageDownloadUrl(effectiveSelected.attachmentKey)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:border-emerald-300"
                  >
                    <Download className="h-3.5 w-3.5 text-emerald-600" />
                    <span>{t.student.downloadMaterial}</span>
                  </a>
                </div>
              )}

              {/* In-Place Socratic Guided Hints Bar (hidden during timed quiz exam lock) */}
              {!isTimedQuizInProgress && (
                <div className="mt-4">
                  <InlineContextualAgentBar
                    slotId="student-assignment-ai"
                    role="student"
                    compact
                    socraticGuardrail
                    title={
                      locale === "en"
                        ? "In-Place Socratic Thinking Hints"
                        : "原位苏格拉底引导 · 分步解题思路提示"
                    }
                    subtitle={
                      locale === "en"
                        ? "Stuck on a step? Get guided hints right beside your problem — answers are never spoiled."
                        : "卡壳时直接在这里获取分步思路提示与引导提问，不遮挡题目、绝不直接给答案"
                    }
                    transientEntity={{
                      type: "assignment",
                      id: effectiveSelected.id,
                      label: pick(effectiveSelected.titleZh, effectiveSelected.titleEn),
                      sublabel: pick(effectiveSelected.courseNameZh, effectiveSelected.courseNameEn),
                    }}
                    actions={[
                      {
                        id: "step-hints",
                        label: locale === "en" ? "Step-by-Step Hints" : "分步解题思路提示",
                        prompt:
                          locale === "en"
                            ? `I am working on "${pick(effectiveSelected.titleZh, effectiveSelected.titleEn)}" (${pick(effectiveSelected.courseNameZh, effectiveSelected.courseNameEn)}). Give me a step-by-step thinking scaffold and 1 guiding question without giving away the answer.`
                            : `我正在做作业《${pick(effectiveSelected.titleZh, effectiveSelected.titleEn)}》（${pick(effectiveSelected.courseNameZh, effectiveSelected.courseNameEn)}），请给我分步解题思路提示，并用 1 个启发式问题引导我迈出第一步（不要直接给答案）。`,
                      },
                      {
                        id: "decompose-knowns",
                        label: locale === "en" ? "Break Down Knowns" : "拆解已知条件与考点",
                        prompt:
                          locale === "en"
                            ? `Help me identify the key concepts and known conditions in "${pick(effectiveSelected.titleZh, effectiveSelected.titleEn)}" using Socratic questions.`
                            : `请帮我梳理《${pick(effectiveSelected.titleZh, effectiveSelected.titleEn)}》涉及的核心知识点与审题关键点，并用提问引导我自己串联条件。`,
                      },
                      {
                        id: "check-blindspot",
                        label: locale === "en" ? "Check My Blind Spots" : "排查常见易错点",
                        prompt:
                          locale === "en"
                            ? `What common pitfalls should I watch out for in "${pick(effectiveSelected.titleZh, effectiveSelected.titleEn)}"? Ask me a quick check question.`
                            : `做《${pick(effectiveSelected.titleZh, effectiveSelected.titleEn)}》这类题时最容易踩哪些坑？请用 1 个反问帮我自查。`,
                      },
                    ]}
                    testId="student-assignment-inline-ai"
                  />
                </div>
              )}

              {/* 手动统一放分模式下：成绩待发布提示 */}
              {isGradePendingReleaseForViewer(effectiveSelected) && (
                <div
                  className="mt-4 flex items-center gap-2.5 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-900"
                  data-testid="student-grade-pending-release-banner"
                >
                  <Clock className="h-4 w-4 shrink-0 text-amber-600" />
                  <div>
                    <p className="font-semibold">作业已批改 · 成绩待统一发布</p>
                    <p className="mt-0.5 text-xs text-amber-800/90">
                      老师已完成批改，待全班统一放分后将为您展示最终成绩、逐项量规得分与老师评语。
                    </p>
                  </div>
                </div>
              )}

              {/* Graded & Returned Score, Teacher Feedback & AI Feedback */}
              {!isGradePendingReleaseForViewer(effectiveSelected) &&
                (effectiveSelected.submissionStatus === "graded" ||
                  (effectiveSelected.submissionStatus === "returned" &&
                    (typeof effectiveSelected.score === "number" ||
                      Boolean(effectiveSelected.feedback) ||
                      Boolean(effectiveSelected.aiFeedback)))) && (
                <div
                  className={`mt-4 space-y-3 rounded-xl border p-4 ${
                    effectiveSelected.submissionStatus === "graded"
                      ? "border-emerald-200 bg-emerald-50/50"
                      : "border-orange-200 bg-orange-50/40"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {typeof effectiveSelected.score === "number" ||
                    effectiveSelected.submissionStatus === "graded" ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-sm font-bold tabular-nums ${
                            effectiveSelected.submissionStatus === "graded"
                              ? "text-emerald-900"
                              : "text-orange-900"
                          }`}
                        >
                          {effectiveSelected.submissionStatus === "returned"
                            ? locale === "en"
                              ? "Previous Score"
                              : "上次得分"
                            : t.common.score}
                          : {effectiveSelected.score ?? 0} / {effectiveSelected.maxScore}
                        </span>
                        {effectiveSelected.isLate && (
                          <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-700">
                            {t.assignmentPolicy.lateBadge}
                          </span>
                        )}
                        {(effectiveSelected.latePenaltyApplied ?? 0) > 0 && (
                          <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-semibold text-orange-800 tabular-nums">
                            {t.assignmentPolicy.latePenaltyBadge.replace(
                              "{points}",
                              String(effectiveSelected.latePenaltyApplied),
                            )}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="text-sm font-bold text-orange-900">
                        {locale === "en" ? "Teacher & AI Review Context" : "上次批改反馈"}
                      </span>
                    )}
                    {effectiveSelected.submissionStatus === "graded" && (
                      <div className="flex flex-wrap items-center gap-2">
                        {(effectiveSelected.importedMistakeCount ?? 0) > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-800">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {t.student.alreadyImportedBadge}
                          </span>
                        )}
                        {effectiveSelected.submissionId && (
                          <button
                            type="button"
                            disabled={importingKey === effectiveSelected.submissionId}
                            onClick={() => void handleImportMistake(effectiveSelected.submissionId!)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                          >
                            <BookMarked className="h-3.5 w-3.5" />
                            <span>
                              {importingKey === effectiveSelected.submissionId
                                ? t.student.importingMistake
                                : t.student.addToMistakesBtn}
                            </span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {effectiveSelected.feedback && (
                    <div className="rounded-lg bg-[var(--surface-card)] p-3 text-xs text-[var(--ink-secondary)]">
                      <p className="font-semibold text-emerald-800">
                        {t.student.teacherFeedbackLabel}
                      </p>
                      <div className="mt-1">
                        <RichContentRenderer content={effectiveSelected.feedback} compact />
                      </div>
                    </div>
                  )}

                  {effectiveSelected.aiFeedback && (
                    <div className="rounded-lg border border-teal-200/80 bg-teal-50/50 p-3 text-xs text-[var(--ink-secondary)]">
                      <p className="font-semibold text-teal-800">{t.student.aiFeedbackTitle}</p>
                      <div className="mt-1">
                        <RichContentRenderer
                          content={effectiveSelected.aiFeedback.feedback}
                          compact
                        />
                      </div>
                      {effectiveSelected.aiFeedback.strengths.length > 0 && (
                        <p className="mt-2">
                          <span className="font-semibold text-emerald-700">
                            {t.student.aiStrengthsLabel}:{" "}
                          </span>
                          {effectiveSelected.aiFeedback.strengths.join(" · ")}
                        </p>
                      )}
                      {effectiveSelected.aiFeedback.weaknesses.length > 0 && (
                        <p className="mt-1">
                          <span className="font-semibold text-amber-700">
                            {t.student.aiWeaknessesLabel}:{" "}
                          </span>
                          {effectiveSelected.aiFeedback.weaknesses.join(" · ")}
                        </p>
                      )}
                      {effectiveSelected.aiFeedback.knowledgeGaps.length > 0 && (
                        <p className="mt-1">
                          <span className="font-semibold text-rose-700">
                            {t.student.aiKnowledgeGapsLabel}:{" "}
                          </span>
                          {effectiveSelected.aiFeedback.knowledgeGaps.join(" · ")}
                        </p>
                      )}
                    </div>
                  )}

                  {effectiveSelected.submissionStatus === "graded" && (
                    <p className="text-xs text-emerald-700">{t.student.alreadyGradedNotice}</p>
                  )}
                </div>
              )}

              {/* Grading Rubric & Per-Criterion Scores */}
              {effectiveSelected.rubric.length > 0 && (
                <div className="mt-4 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3.5">
                  <h4 className="mb-2 text-xs font-bold text-[var(--ink-secondary)]">
                    {t.student.rubricTitle}
                  </h4>
                  <div className="space-y-1.5">
                    {effectiveSelected.rubric.map((item, idx) => {
                      const pendingRelease = isGradePendingReleaseForViewer(effectiveSelected);
                      const earned = pendingRelease
                        ? undefined
                        : effectiveSelected.rubricScores?.find(
                            (rs) => rs.criterion === item.criterion,
                          );
                      return (
                        <div
                          key={`${item.criterion}-${idx}`}
                          className="space-y-1.5 rounded-lg bg-[var(--surface-card)] px-3 py-2 text-xs shadow-2xs"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="font-semibold text-[var(--ink-primary)]">{item.criterion}</p>
                              {item.description && (
                                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                                  {item.description}
                                </p>
                              )}
                            </div>
                            <span className="shrink-0 rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-bold text-emerald-700 tabular-nums">
                              {earned
                                ? `${t.student.rubricEarnedLabel} ${earned.score}/${item.maxPoints}`
                                : `${item.maxPoints} ${t.teacher.asgPointsUnit}`}
                            </span>
                          </div>
                          {Array.isArray(item.levels) && item.levels.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-0.5">
                              {item.levels.map((lvl, lIdx) => {
                                const matched = earned !== undefined && earned.score === lvl.points;
                                return (
                                  <span
                                    key={lIdx}
                                    title={lvl.description || undefined}
                                    className={`rounded-md border px-2 py-0.5 text-xs ${
                                      matched
                                        ? "border-emerald-400 bg-emerald-50 font-semibold text-emerald-800"
                                        : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-muted)]"
                                    }`}
                                  >
                                    {lvl.label} ({lvl.points}分)
                                    {lvl.description ? ` · ${lvl.description}` : ""}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 学生历史提交版本记录 */}
              {effectiveSelected.submissionId &&
                ((effectiveSelected.versionCount ?? 0) > 0 ||
                  (effectiveSelected.revisionCount ?? 0) > 0) && (
                  <div className="mt-4">
                    <SubmissionVersionComparePanel
                      submissionId={effectiveSelected.submissionId}
                      versionCount={
                        effectiveSelected.versionCount ?? effectiveSelected.revisionCount ?? 0
                      }
                      maxScore={effectiveSelected.maxScore}
                      mode="student"
                    />
                  </div>
                )}

              {/* Loop 8 + Wave 25-1: Timed Quiz Server-Synced Timer Banner & Start Gate */}
              {effectiveSelected.timeLimitMinutes && effectiveSelected.timeLimitMinutes > 0 && (() => {
                const alertLevel =
                  remainingSec !== null ? resolveTimedQuizAlertLevel(remainingSec) : "normal";
                const startDisabled = startingQuiz || !(policyEval?.canStart ?? !lateLockState.isLocked);
                const startLockReason = policyEval?.lockReason ?? null;
                return (
                  <div
                    className={`mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
                      alertLevel === "warn1m" || alertLevel === "expired"
                        ? "border-rose-300 bg-rose-50 text-rose-800"
                        : alertLevel === "warn5m"
                          ? "border-amber-300 bg-amber-50 text-amber-900"
                          : "border-[var(--role-border)] bg-[var(--role-soft)]/80 text-[var(--role-soft-ink)]"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2 font-semibold">
                      <Clock className="h-4 w-4 shrink-0" />
                      {quizLockedBeforeStart ? (
                        <span>
                          {locale === "en"
                            ? `Timed Quiz (${effectiveSelected.timeLimitMinutes} min) — Click Start to begin server timer`
                            : `限时测验（限时 ${effectiveSelected.timeLimitMinutes} 分钟）— 点击“开始答题”启动服务端计时`}
                        </span>
                      ) : remainingSec !== null ? (
                        <>
                          <span className="tabular-nums">
                            {locale === "en" ? "Remaining Time" : "剩余时间"}:{" "}
                            {formatCountdownClock(remainingSec)}
                          </span>
                          {alertLevel === "warn5m" && (
                            <span className="rounded-full bg-amber-200/70 px-2 py-0.5 text-xs font-bold text-amber-950">
                              {locale === "en" ? "Under 5 min left" : "剩余不足 5 分钟"}
                            </span>
                          )}
                          {alertLevel === "warn1m" && (
                            <span className="rounded-full bg-rose-200/80 px-2 py-0.5 text-xs font-bold text-rose-950">
                              {locale === "en" ? "Under 1 min left" : "剩余不足 1 分钟"}
                            </span>
                          )}
                        </>
                      ) : (
                        <span>
                          {locale === "en"
                            ? `Time Limit: ${effectiveSelected.timeLimitMinutes} min`
                            : `测验限时：${effectiveSelected.timeLimitMinutes} 分钟`}
                        </span>
                      )}
                    </div>
                    {quizLockedBeforeStart && (
                      <div className="flex flex-wrap items-center gap-2">
                        {startLockReason && (
                          <span
                            data-testid="timed-quiz-start-disabled-reason"
                            className="text-xs font-medium text-rose-700"
                          >
                            {formatLatePolicyLockMessage(
                              startLockReason,
                              effectiveSelected,
                              locale,
                              "start",
                            )}
                          </span>
                        )}
                        <button
                          type="button"
                          data-testid="start-timed-quiz-btn"
                          disabled={startDisabled}
                          onClick={() => void handleStartTimedQuiz()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                        >
                          <Play className="h-3.5 w-3.5" />
                          {startingQuiz
                            ? locale === "en"
                              ? "Starting..."
                              : "正在开始..."
                            : locale === "en"
                              ? "Start Timed Quiz"
                              : "开始限时答题"}
                        </button>
                      </div>
                    )}
                    {!quizLockedBeforeStart &&
                      autoSubmitPhaseMap[effectiveSelected.id] === "failed" && (
                        <button
                          type="button"
                          data-testid="panel-timed-quiz-retry-btn"
                          disabled={submitting}
                          onClick={() =>
                            void executeAutoSubmit(effectiveSelected.id, { manualRetry: true })
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {submitting
                            ? locale === "en"
                              ? "Retrying..."
                              : "正在重试..."
                            : locale === "en"
                              ? "Retry Submit"
                              : "重新交卷"}
                        </button>
                      )}
                  </div>
                );
              })()}

              {/* Structured Quiz Questions */}
              {effectiveSelected.questions.length > 0 && !quizLockedBeforeStart && (
                <div className="mt-4 space-y-3">
                  {/* Question Number Navigation Grid + Flag Status */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/80 px-3.5 py-2.5">
                    <h4 className="text-xs font-bold text-[var(--ink-secondary)]">
                      {t.student.quizQuestionsTitle} ({effectiveSelected.questions.length})
                    </h4>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {effectiveSelected.questions.map((q, idx) => {
                        const ans = (quizAnswers[q.id] ?? "").trim();
                        const isFlagged = Boolean(flaggedIds[q.id]);
                        const qGrade =
                          effectiveSelected.submissionStatus === "graded"
                            ? effectiveSelected.questionGrades?.find((g) => g.questionId === q.id)
                            : undefined;
                        const hasSubjScore = Boolean(
                          qGrade && !qGrade.isObjective && typeof qGrade.earnedPoints === "number",
                        );
                        const subjFull =
                          hasSubjScore && qGrade!.earnedPoints! >= qGrade!.maxPoints;
                        const subjZero = hasSubjScore && qGrade!.earnedPoints! <= 0;
                        return (
                          <button
                            key={`nav-${q.id}`}
                            type="button"
                            onClick={() => {
                              safeScrollIntoView(document.getElementById(`student-q-${q.id}`), {
                                behavior: "smooth",
                                block: "center",
                              });
                            }}
                            className={`relative flex h-7 w-7 items-center justify-center rounded-lg border text-xs font-bold transition ${
                              qGrade?.isObjective
                                ? qGrade.isCorrect
                                  ? "border-emerald-400 bg-emerald-100 text-emerald-800"
                                  : "border-rose-400 bg-rose-100 text-rose-800"
                                : hasSubjScore
                                  ? subjFull
                                    ? "border-emerald-400 bg-emerald-100 text-emerald-800"
                                    : subjZero
                                      ? "border-rose-400 bg-rose-100 text-rose-800"
                                      : "border-amber-400 bg-amber-100 text-amber-900"
                                  : isFlagged
                                    ? "border-amber-400 bg-amber-100 text-amber-900"
                                    : ans
                                      ? "border-emerald-400 bg-emerald-100 text-emerald-800"
                                      : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:border-[var(--role-border)]"
                            }`}
                            title={
                              qGrade?.isObjective
                                ? qGrade.isCorrect
                                  ? locale === "en"
                                    ? "Correct"
                                    : "回答正确"
                                  : locale === "en"
                                    ? "Incorrect"
                                    : "回答错误"
                                : hasSubjScore
                                  ? locale === "en"
                                    ? `Graded: ${qGrade!.earnedPoints}/${qGrade!.maxPoints}`
                                    : `已批改：${qGrade!.earnedPoints}/${qGrade!.maxPoints} 分`
                                  : isFlagged
                                    ? locale === "en"
                                      ? "Flagged for review"
                                      : "已标记待复查"
                                    : ans
                                      ? locale === "en"
                                        ? "Answered"
                                        : "已作答"
                                      : locale === "en"
                                        ? "Unanswered"
                                        : "未作答"
                            }
                          >
                            {idx + 1}
                            {isFlagged && effectiveSelected.submissionStatus !== "graded" && (
                              <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-amber-500" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {effectiveSelected.submissionStatus === "graded" &&
                    effectiveSelected.answersReleased === false && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-300">
                        {locale === "en"
                          ? effectiveSelected.answerReleasePolicy === "after_due"
                            ? "Your work has been graded. Reference answers and question-by-question explanations will be revealed automatically after the deadline."
                            : "Your work has been graded. Reference answers and question-by-question explanations are currently hidden until your teacher releases them."
                          : effectiveSelected.answerReleasePolicy === "after_due"
                            ? "作业已完成批改。标准答案与逐题解析将在截止时间后自动公开。"
                            : "作业已完成批改。标准答案与逐题解析暂未公开，待教师手动公布后可查看。"}
                      </div>
                    )}

                  {effectiveSelected.questions.map((q, idx) => {
                    const qImportKey = effectiveSelected.submissionId
                      ? `${effectiveSelected.submissionId}:${q.id}`
                      : null;
                    const currentAnswer =
                      selectedId === effectiveSelected.id
                        ? (quizAnswers[q.id] ?? "")
                        : (effectiveSelected.quizAnswers.find((a) => a.questionId === q.id)
                            ?.answer ?? "");
                    const isFlagged = Boolean(flaggedIds[q.id]);
                    const qGrade =
                      effectiveSelected.submissionStatus === "graded"
                        ? effectiveSelected.questionGrades?.find((g) => g.questionId === q.id)
                        : undefined;
                    const hasSubjectiveScore = Boolean(
                      qGrade && !qGrade.isObjective && typeof qGrade.earnedPoints === "number",
                    );
                    const subjectiveFull =
                      hasSubjectiveScore && qGrade!.earnedPoints! >= qGrade!.maxPoints;
                    const subjectiveZero = hasSubjectiveScore && qGrade!.earnedPoints! <= 0;
                    const referenceAnswer =
                      effectiveSelected.submissionStatus === "graded"
                        ? (q.answerKey || qGrade?.answerKey || "").trim()
                        : "";
                    const hasOptions =
                      q.type === "multiple-choice" && Array.isArray(q.options) && q.options.length > 0;
                    const selectedMulti = currentAnswer
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean);

                    const launchSingleQuestionTutor = () => {
                      if (isTimedQuizInProgress) {
                        return;
                      }
                      const promptLines = [
                        locale === "en"
                          ? `Please help me understand Question ${idx + 1} from "${pick(effectiveSelected.titleZh, effectiveSelected.titleEn)}":`
                          : `请用苏格拉底启发式方法辅导我理解《${pick(effectiveSelected.titleZh, effectiveSelected.titleEn)}》的第 ${idx + 1} 题：`,
                        `${locale === "en" ? "Question" : "题干"}：${q.prompt}`,
                      ];
                      if (currentAnswer.trim()) {
                        promptLines.push(
                          `${locale === "en" ? "My Answer" : "我的作答"}：${currentAnswer.trim()}`,
                        );
                      }
                      if (effectiveSelected.submissionStatus === "graded") {
                        if (typeof qGrade?.earnedPoints === "number") {
                          promptLines.push(
                            `${locale === "en" ? "Score" : "本题得分"}：${qGrade.earnedPoints}/${qGrade.maxPoints}`,
                          );
                        }
                        if (qGrade?.comment) {
                          promptLines.push(
                            `${locale === "en" ? "Teacher Comment" : "教师评语"}：${qGrade.comment}`,
                          );
                        }
                        if (referenceAnswer) {
                          promptLines.push(
                            `${locale === "en" ? "Reference Answer" : "参考答案"}：${referenceAnswer}`,
                          );
                        }
                      }
                      onStartTutor({
                        title:
                          locale === "en"
                            ? `${pick(effectiveSelected.titleZh, effectiveSelected.titleEn)} · Q${idx + 1}`
                            : `${pick(effectiveSelected.titleZh, effectiveSelected.titleEn)} · 第${idx + 1}题`,
                        subject: pick(effectiveSelected.courseNameZh, effectiveSelected.courseNameEn),
                        assignmentId: effectiveSelected.id,
                        textbookId: effectiveSelected.textbookId ?? undefined,
                        chapterId: effectiveSelected.chapterId ?? undefined,
                        initialPrompt: promptLines.join("\n"),
                      });
                    };

                    return (
                      <div
                        id={`student-q-${q.id}`}
                        key={q.id}
                        className={`rounded-xl border p-3.5 transition ${
                          qGrade?.isObjective
                            ? qGrade.isCorrect
                              ? "border-emerald-200 bg-emerald-50/30"
                              : "border-rose-200 bg-rose-50/30"
                            : hasSubjectiveScore
                              ? subjectiveFull
                                ? "border-emerald-200 bg-emerald-50/30"
                                : subjectiveZero
                                  ? "border-rose-200 bg-rose-50/30"
                                  : "border-amber-200 bg-amber-50/30"
                              : isFlagged
                                ? "border-amber-300 bg-amber-50/35"
                                : "border-[var(--surface-border)] bg-[var(--surface-muted)]/60"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2 text-xs font-semibold text-[var(--ink-primary)]">
                          <div className="flex min-w-0 items-start gap-1.5">
                            <span className="shrink-0">{idx + 1}.</span>
                            <RichContentRenderer content={q.prompt} compact />
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                            {qGrade?.isObjective && (
                              <span
                                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${
                                  qGrade.isCorrect
                                    ? "bg-emerald-100 text-emerald-800"
                                    : "bg-rose-100 text-rose-800"
                                }`}
                              >
                                {qGrade.isCorrect ? (
                                  <CheckCircle2 className="h-3 w-3" />
                                ) : (
                                  <XCircle className="h-3 w-3" />
                                )}
                                {qGrade.isCorrect
                                  ? locale === "en"
                                    ? "Correct"
                                    : "回答正确"
                                  : locale === "en"
                                    ? "Incorrect"
                                    : "回答错误"}
                              </span>
                            )}
                            {hasSubjectiveScore && (
                              <span
                                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                                  subjectiveFull
                                    ? "bg-emerald-100 text-emerald-800"
                                    : subjectiveZero
                                      ? "bg-rose-100 text-rose-800"
                                      : "bg-amber-100 text-amber-900"
                                }`}
                              >
                                {subjectiveFull ? (
                                  <CheckCircle2 className="h-3 w-3" />
                                ) : subjectiveZero ? (
                                  <XCircle className="h-3 w-3" />
                                ) : (
                                  <AlertTriangle className="h-3 w-3" />
                                )}
                                {subjectiveFull
                                  ? locale === "en"
                                    ? "Full Credit"
                                    : "满分"
                                  : subjectiveZero
                                    ? locale === "en"
                                      ? "0 pts"
                                      : "待订正"
                                    : locale === "en"
                                      ? "Partial Credit"
                                      : "部分得分"}
                              </span>
                            )}
                            {effectiveSelected.submissionStatus !== "graded" && (
                              <button
                                type="button"
                                onClick={() =>
                                  setFlaggedIds((prev) => ({ ...prev, [q.id]: !prev[q.id] }))
                                }
                                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium transition ${
                                  isFlagged
                                    ? "border-amber-300 bg-amber-100 text-amber-800"
                                    : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-muted)] hover:text-amber-700"
                                }`}
                              >
                                <Flag className="h-3 w-3" />
                                {isFlagged
                                  ? locale === "en"
                                    ? "Flagged"
                                    : "已标记"
                                  : locale === "en"
                                    ? "Flag"
                                    : "标记复查"}
                              </button>
                            )}
                            <span className="text-emerald-700 tabular-nums">
                              {typeof qGrade?.earnedPoints === "number"
                                ? `${qGrade.earnedPoints}/${qGrade.maxPoints} ${t.teacher.asgPointsUnit}`
                                : `${q.points} ${t.teacher.asgPointsUnit}`}
                            </span>
                            {!isTimedQuizInProgress && (
                              <button
                                type="button"
                                data-testid={`question-ask-ai-btn-${q.id}`}
                                onClick={launchSingleQuestionTutor}
                                className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100"
                              >
                                <Sparkles className="h-3 w-3" />
                                <span>{locale === "en" ? "Ask AI" : "问 AI 这道题"}</span>
                              </button>
                            )}
                            {effectiveSelected.submissionStatus === "graded" &&
                              effectiveSelected.submissionId && (
                                <button
                                  type="button"
                                  disabled={importingKey === qImportKey}
                                  onClick={() =>
                                    void handleImportMistake(effectiveSelected.submissionId!, q.id)
                                  }
                                  className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                                >
                                  {importingKey === qImportKey
                                    ? t.student.importingMistake
                                    : t.student.importSingleQuestionBtn}
                                </button>
                              )}
                          </div>
                        </div>

                        {hasOptions ? (
                          <div className="mt-2.5 space-y-1.5">
                            {q.allowMultiple && (
                              <p className="text-xs font-medium text-[var(--role-soft-ink)]">
                                {locale === "en"
                                  ? "Multiple selection allowed"
                                  : "多选题（可选择多个选项）"}
                              </p>
                            )}
                            {q.options!.map((opt, optIdx) => {
                              const letter = String.fromCharCode(65 + optIdx);
                              const optionKey = q.optionKeys?.[optIdx] || letter;
                              const optLabel = opt.trim();
                              const checked = q.allowMultiple
                                ? selectedMulti.includes(optionKey) ||
                                  selectedMulti.includes(optLabel)
                                : currentAnswer.trim().toUpperCase() === optionKey.toUpperCase() ||
                                  currentAnswer.trim() === optLabel;
                              return (
                                <label
                                  key={`${q.id}-${optionKey}-${optIdx}`}
                                  className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-xs transition ${
                                    checked
                                      ? "border-emerald-400 bg-emerald-50 font-semibold text-emerald-950"
                                      : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:border-emerald-300"
                                  }`}
                                >
                                  <input
                                    type={q.allowMultiple ? "checkbox" : "radio"}
                                    name={`student-asg-${q.id}`}
                                    disabled={effectiveSelected.submissionStatus === "graded"}
                                    checked={checked}
                                    onChange={() => {
                                      if (selectedId !== effectiveSelected.id) {
                                        hydrateDraftFromAssignment(effectiveSelected);
                                      }
                                      if (q.allowMultiple) {
                                        toggleMultiChoiceOption(q.id, optionKey);
                                      } else {
                                        setQuizAnswers((prev) => ({ ...prev, [q.id]: optionKey }));
                                      }
                                    }}
                                    className="accent-emerald-600"
                                  />
                                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--surface-muted)] text-xs font-bold text-[var(--ink-secondary)]">
                                    {letter}
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <RichContentRenderer content={optLabel} compact />
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        ) : effectiveSelected.submissionStatus === "graded" ? (
                          (() => {
                            const gradedDisplay = resolveGradedReadOnlyDisplay(
                              currentAnswer,
                              normalizedLocale,
                            );
                            return (
                              <div className="mt-2 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 text-xs text-[var(--ink-primary)]">
                                {gradedDisplay.isEmpty ? (
                                  <span className="italic text-[var(--ink-muted)]">
                                    {gradedDisplay.emptyLabel}
                                  </span>
                                ) : (
                                  <RichContentRenderer content={gradedDisplay.content} compact />
                                )}
                              </div>
                            );
                          })()
                        ) : (
                          <div className="mt-2 space-y-2">
                            <div className="flex items-center gap-1.5">
                              <input
                                ref={(el) => {
                                  shortAnswerInputRefs.current[q.id] = el;
                                }}
                                type="text"
                                value={currentAnswer}
                                onSelect={(e) => syncShortAnswerSelection(q.id, e.currentTarget)}
                                onClick={(e) => syncShortAnswerSelection(q.id, e.currentTarget)}
                                onKeyUp={(e) => syncShortAnswerSelection(q.id, e.currentTarget)}
                                onBlur={(e) => syncShortAnswerSelection(q.id, e.currentTarget)}
                                onChange={(e) => {
                                  if (selectedId !== effectiveSelected.id) {
                                    hydrateDraftFromAssignment(effectiveSelected);
                                  }
                                  syncShortAnswerSelection(q.id, e.currentTarget);
                                  setQuizAnswers((prev) => ({ ...prev, [q.id]: e.target.value }));
                                }}
                                placeholder={t.student.quizAnswerPlaceholder}
                                className="flex-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setActiveFormulaQuestionId((prev) =>
                                    prev === q.id ? null : q.id,
                                  )
                                }
                                className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-2 text-xs font-semibold transition ${
                                  activeFormulaQuestionId === q.id
                                    ? "border-emerald-400 bg-emerald-50 text-emerald-700"
                                    : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:border-emerald-300 hover:text-emerald-700"
                                }`}
                                title={locale === "en" ? "Insert inline formula at cursor" : "在光标处插入行内公式"}
                              >
                                <Sigma className="h-3.5 w-3.5" />
                                <span>{locale === "en" ? "Formula" : "公式"}</span>
                              </button>
                            </div>
                            {activeFormulaQuestionId === q.id && (
                              <LazyMathFormulaInput
                                value={shortAnswerFormulaDrafts[q.id] ?? ""}
                                locale={normalizedLocale}
                                onChange={(latex) => {
                                  setShortAnswerFormulaDrafts((prev) => ({
                                    ...prev,
                                    [q.id]: latex,
                                  }));
                                }}
                                onInsert={(wrapped) => {
                                  insertIntoShortAnswer(q.id, wrapped);
                                  setShortAnswerFormulaDrafts((prev) => ({
                                    ...prev,
                                    [q.id]: "",
                                  }));
                                }}
                                compact
                              />
                            )}
                            {shouldShowShortAnswerFormulaPreview(currentAnswer) && (
                              <div
                                data-testid={`short-answer-preview-${q.id}`}
                                className="rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-3 py-2 text-xs text-[var(--ink-primary)]"
                              >
                                <span className="mb-1 block text-xs font-semibold text-[var(--ink-muted)]">
                                  {locale === "en" ? "Live Formula Preview" : "公式混排实时预览"}
                                </span>
                                <RichContentRenderer content={currentAnswer} compact />
                              </div>
                            )}
                          </div>
                        )}

                        {effectiveSelected.submissionStatus === "graded" && qGrade?.comment && (
                          <div className="mt-2.5 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)]/60 px-3 py-2 text-xs">
                            <span className="font-semibold text-[var(--role-soft-ink)]">
                              {locale === "en" ? "Teacher Comment: " : "教师逐题评语："}
                            </span>
                            <div className="mt-1 text-[var(--ink-secondary)]">
                              <RichContentRenderer content={qGrade.comment} compact />
                            </div>
                          </div>
                        )}

                        {effectiveSelected.submissionStatus === "graded" && referenceAnswer && (
                          <div className="mt-2.5 rounded-lg border border-emerald-200/80 bg-[var(--surface-card)]/90 px-3 py-2 text-xs">
                            <span className="font-semibold text-emerald-800">
                              {locale === "en" ? "Reference Answer: " : "参考答案："}
                            </span>
                            <div className="mt-1 text-[var(--ink-secondary)]">
                              <RichContentRenderer content={referenceAnswer} compact />
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Pre-start Lock Gate for Timed Quizzes */}
              {quizLockedBeforeStart ? (
                <div className="mt-4 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/60 p-5 text-center text-xs text-[var(--role-soft-ink)]">
                  <p className="font-semibold">
                    {locale === "en"
                      ? "Timed quiz is locked until you start the timer."
                      : "限时测验尚未开考，作答区、附件上传与提交按钮已锁定。"}
                  </p>
                  <p className="mt-1 text-xs opacity-85">
                    {locale === "en"
                      ? 'Click "Start Timed Quiz" above to unlock questions, written response, and submission.'
                      : "请先点击上方“开始限时答题”按钮启动服务端计时，再开始作答并提交。"}
                  </p>
                </div>
              ) : (
                <>
              {/* Written Response */}
              <div className="mt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-xs font-semibold text-[var(--ink-primary)]">
                    {t.student.answerTextLabel}
                  </label>
                  {effectiveSelected.submissionStatus !== "graded" && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <div
                        className="inline-flex rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-0.5"
                        role="tablist"
                        aria-label={locale === "en" ? "Answer view mode" : "作答视图切换"}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={writtenViewMode === "edit"}
                          onClick={() => setWrittenViewMode("edit")}
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold transition ${
                            writtenViewMode === "edit"
                              ? "bg-[var(--surface-card)] text-emerald-700 shadow-2xs"
                              : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                          }`}
                        >
                          <Pencil className="h-3 w-3" />
                          <span>{locale === "en" ? "Edit" : "编辑"}</span>
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={writtenViewMode === "preview"}
                          onClick={() => setWrittenViewMode("preview")}
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold transition ${
                            writtenViewMode === "preview"
                              ? "bg-[var(--surface-card)] text-emerald-700 shadow-2xs"
                              : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                          }`}
                        >
                          <Eye className="h-3 w-3" />
                          <span>{locale === "en" ? "Preview" : "预览"}</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => setShowWrittenFormula((v) => !v)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                          showWrittenFormula
                            ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                            : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:border-emerald-300 hover:text-emerald-700"
                        }`}
                      >
                        <Sigma className="h-3 w-3" />
                        <span>{locale === "en" ? "Insert Formula" : "插入公式"}</span>
                      </button>

                      {featureFlags.enableStemWorkbench && (
                        <button
                          type="button"
                          data-testid="open-stem-workbench-btn"
                          onClick={() => setStemDrawerOpen(true)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2.5 py-1 text-xs font-semibold text-[var(--tone-info-ink)] transition hover:opacity-90"
                        >
                          <Layers className="h-3 w-3" />
                          <span>{locale === "en" ? "STEM Canvas" : "STEM 画板"}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {showWrittenFormula && effectiveSelected.submissionStatus !== "graded" && (
                  <div className="mt-2">
                    <LazyMathFormulaInput
                      value={writtenFormulaDraft}
                      locale={normalizedLocale}
                      onChange={setWrittenFormulaDraft}
                      onInsert={(wrapped) => {
                        insertIntoWrittenAnswer(wrapped, { padInlineSpace: true });
                        setWrittenFormulaDraft("");
                      }}
                      compact
                    />
                  </div>
                )}
                {(() => {
                  const currentWrittenValue =
                    selectedId === effectiveSelected.id
                      ? answerText
                      : effectiveSelected.submissionContent || "";

                  if (effectiveSelected.submissionStatus === "graded") {
                    const gradedWritten = resolveGradedReadOnlyDisplay(
                      currentWrittenValue,
                      normalizedLocale,
                    );
                    return (
                      <div className="mt-1.5 min-h-[88px] rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-3 text-sm text-[var(--ink-primary)]">
                        {gradedWritten.isEmpty ? (
                          <p className="text-xs italic text-[var(--ink-muted)]">
                            {gradedWritten.emptyLabel}
                          </p>
                        ) : (
                          <RichContentRenderer content={gradedWritten.content} />
                        )}
                      </div>
                    );
                  }

                  if (writtenViewMode === "preview") {
                    return (
                      <div className="mt-1.5 min-h-[116px] rounded-xl border border-emerald-200 bg-[var(--surface-card)] px-3.5 py-3 text-sm text-[var(--ink-primary)]">
                        {currentWrittenValue.trim() ? (
                          <RichContentRenderer content={currentWrittenValue} />
                        ) : (
                          <p className="text-xs italic text-[var(--ink-muted)]">
                            {locale === "en"
                              ? "Nothing to preview yet. Switch to Edit or insert a formula / STEM canvas."
                              : "暂无可预览内容，请切回“编辑”输入文字、公式或插入 STEM 画板。"}
                          </p>
                        )}
                      </div>
                    );
                  }

                  return (
                    <textarea
                      ref={writtenTextareaRef}
                      rows={5}
                      value={currentWrittenValue}
                      onSelect={(e) => syncWrittenSelection(e.currentTarget)}
                      onClick={(e) => syncWrittenSelection(e.currentTarget)}
                      onKeyUp={(e) => syncWrittenSelection(e.currentTarget)}
                      onBlur={(e) => syncWrittenSelection(e.currentTarget)}
                      onChange={(e) => {
                        if (selectedId !== effectiveSelected.id) {
                          hydrateDraftFromAssignment(effectiveSelected);
                        }
                        syncWrittenSelection(e.currentTarget);
                        setAnswerText(e.target.value);
                      }}
                      placeholder={t.student.answerTextPlaceholder}
                      className="mt-1.5 w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2.5 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                  );
                })()}
              </div>

              {/* File & Photo Attachment Dropzone */}
              {effectiveSelected.submissionStatus !== "graded" && (
                <div className="mt-4 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3.5">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-secondary)]">
                      <Paperclip className="h-3.5 w-3.5 text-emerald-600" />
                      {t.student.attachFileTitle}
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => setPhotoModalOpen(true)}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                      >
                        <Camera className="h-3 w-3" />
                        {t.student.takePhotoBtn}
                      </button>
                    </div>
                  </div>
                  <FileUploadDropzone
                    category="homework"
                    scopeId={effectiveSelected.id}
                    label={t.student.uploadFileDropHint}
                    disabled={uploading}
                    onUploadingChange={setUploading}
                    onError={(msg) => setError(msg)}
                    onUploaded={({ object, file }) => {
                      if (selectedId !== effectiveSelected.id) {
                        hydrateDraftFromAssignment(effectiveSelected);
                      }
                      setAttachmentKey(object.key);
                      setAttachmentSize(object.size ?? file.size);
                      setAttachmentTouched(true);
                      setError(null);
                    }}
                  />
                </div>
              )}

              {currentAttachmentKey && (
                <div className="mt-3 space-y-2 rounded-xl border border-emerald-100 bg-emerald-50/50 p-3 text-xs text-emerald-800">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Paperclip className="h-3.5 w-3.5 shrink-0" />
                      <span className="shrink-0 font-semibold">{t.student.attachedFileLabel}:</span>
                      <a
                        href={buildStorageDownloadUrl(currentAttachmentKey, "inline")}
                        target="_blank"
                        rel="noreferrer"
                        className="truncate underline"
                      >
                        {currentAttachmentKey.split("/").pop()}
                      </a>
                      {attachmentSize !== null && (
                        <span className="shrink-0 rounded bg-[var(--surface-card)]/80 px-1.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)] tabular-nums">
                          {formatBytes(attachmentSize)}
                        </span>
                      )}
                    </div>
                    {effectiveSelected.submissionStatus !== "graded" && (
                      <button
                        type="button"
                        onClick={handleRemoveAttachment}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-rose-600 hover:bg-rose-50"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>{t.student.removeAttachmentBtn}</span>
                      </button>
                    )}
                  </div>
                  {isImageAttachment && (
                    <a
                      href={buildStorageDownloadUrl(currentAttachmentKey, "inline")}
                      target="_blank"
                      rel="noreferrer"
                      className="block w-fit overflow-hidden rounded-lg border border-emerald-200/80 bg-[var(--surface-card)]"
                    >
                      <img
                        src={buildStorageDownloadUrl(currentAttachmentKey, "inline")}
                        alt={currentAttachmentKey.split("/").pop() ?? "attachment"}
                        className="max-h-36 max-w-full object-contain"
                      />
                    </a>
                  )}
                </div>
              )}

              {notice && (
                <p className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  {notice}
                </p>
              )}
              {(error || workspaceAutoSubmitError) && (
                <p className="mt-3 text-xs font-medium text-rose-600">
                  {error ?? workspaceAutoSubmitError}
                </p>
              )}

              {effectiveSelected.submissionStatus !== "graded" &&
                (effectiveSelected.status === "published" ||
                  effectiveSelected.status === "closed") && (
                  <>
                    {(policyEval?.isLocked ?? lateLockState.isLocked) && (
                      <div
                        role="alert"
                        data-testid="assignment-policy-lock-banner"
                        className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800"
                      >
                        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                        <span>
                          {formatLatePolicyLockMessage(
                            policyEval?.lockReason ?? lateLockState.lockReason,
                            effectiveSelected,
                            locale,
                            "submit",
                          )}
                        </span>
                      </div>
                    )}
                    {!(policyEval?.isLocked ?? lateLockState.isLocked) &&
                      (policyEval?.isPastDue ?? lateLockState.isPastDue) &&
                      (policyEval?.graceDeadlineIso ?? lateLockState.graceDeadlineIso) && (
                        <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900">
                          <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                          <span>
                            {locale === "en"
                              ? `Past due, but still within the grace window until ${formatStudentDueDateTime(policyEval?.graceDeadlineIso ?? lateLockState.graceDeadlineIso, locale)}.`
                              : `已过截止时间，宽限窗口内仍可提交（宽限截止：${formatStudentDueDateTime(policyEval?.graceDeadlineIso ?? lateLockState.graceDeadlineIso, locale)}）。`}
                          </span>
                        </div>
                      )}
                    {!(policyEval?.isLocked ?? lateLockState.isLocked) &&
                      policyEval?.unsubmitLockReason === "timed_quiz_expired" &&
                      (effectiveSelected.submissionStatus === "submitted" ||
                        effectiveSelected.submissionStatus === "late") && (
                        <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900">
                          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                          <span>
                            {formatLatePolicyLockMessage(
                              "timed_quiz_expired",
                              effectiveSelected,
                              locale,
                              "unsubmit",
                            )}
                          </span>
                        </div>
                      )}
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      {draftSavedAt && (
                        <span className="inline-flex items-center gap-1 text-xs text-[var(--ink-muted)]">
                          <Save className="h-3 w-3 text-emerald-600" />
                          {t.loop7.draftSavedIndicator}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {(effectiveSelected.submissionStatus === "submitted" ||
                        effectiveSelected.submissionStatus === "late") && (
                        <button
                          type="button"
                          data-testid="unsubmit-assignment-btn"
                          disabled={
                            unsubmitting ||
                            !(policyEval?.canUnsubmit ?? !lateLockState.isLocked)
                          }
                          title={
                            policyEval?.unsubmitLockReason
                              ? formatLatePolicyLockMessage(
                                  policyEval.unsubmitLockReason,
                                  effectiveSelected,
                                  locale,
                                  "unsubmit",
                                )
                              : undefined
                          }
                          onClick={() => void handleUnsubmit()}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-800 transition hover:bg-amber-100 disabled:opacity-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>{t.loop7.unsubmitBtn}</span>
                        </button>
                      )}
                      <SandboxWriteGuard hint={t.auth.sandboxReadOnlySubmitAssignmentHint}>
                        <button
                          type="button"
                          data-testid="submit-assignment-btn"
                          disabled={
                            isSandbox ||
                            submitting ||
                            !(policyEval?.canSubmit ?? !lateLockState.isLocked)
                          }
                          aria-disabled={isSandbox || undefined}
                          title={
                            isSandbox
                              ? t.auth.sandboxReadOnlySubmitAssignmentHint
                              : policyEval?.lockReason
                                ? formatLatePolicyLockMessage(
                                    policyEval.lockReason,
                                    effectiveSelected,
                                    locale,
                                    "submit",
                                  )
                                : undefined
                          }
                          onClick={() => void handleSubmit()}
                          className={`btn-3d-emerald inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-semibold text-white disabled:opacity-50 ${
                            isSandbox ? "pointer-events-none" : ""
                          }`}
                        >
                          {isSandbox ? (
                            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {submitting
                              ? t.student.submittingWork
                              : effectiveSelected.submissionStatus === "returned"
                                ? t.loop7.resubmitBtn
                                : effectiveSelected.submissionStatus === "pending"
                                  ? t.student.submitWorkBtn
                                  : t.student.resubmitWorkBtn}
                          </span>
                        </button>
                      </SandboxWriteGuard>
                    </div>
                  </div>
                  </>
                )}
                </>
              )}
            </Paper>
          )}
        </ContentFadeIn>
      )}
      <PhotoCaptureModal
        open={photoModalOpen}
        locale={locale}
        title={locale === "en" ? "Crop & Enhance Homework Photo" : "拍照裁剪与去阴影增强作业照片"}
        onClose={() => setPhotoModalOpen(false)}
        onConfirm={handleHomeworkPhotoConfirmed}
      />
      {featureFlags.enableStemWorkbench && stemDrawerOpen && (
        <Suspense
          fallback={
            <div className="k12-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[2px]">
              <div className="k12-modal-enter rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] px-5 py-3.5 text-xs font-medium text-[var(--ink-primary)] shadow-lg">
                {locale === "en"
                  ? "Loading interactive STEM workbench..."
                  : "正在按需加载交互式 STEM 画板…"}
              </div>
            </div>
          }
        >
          <LazyStemWorkbenchDrawer
            open={stemDrawerOpen}
            locale={normalizedLocale}
            onClose={() => setStemDrawerOpen(false)}
            onInsertBlock={(markdownBlock) =>
              insertIntoWrittenAnswer(markdownBlock, { block: true })
            }
            onInsertSummary={(summaryMarkdown) =>
              insertIntoWrittenAnswer(summaryMarkdown, { block: true })
            }
          />
        </Suspense>
      )}
    </div>
  );
}
