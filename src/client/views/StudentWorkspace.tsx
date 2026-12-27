import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Flame,
  Focus,
  Link2,
  Minimize2,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentFocusedEntity,
  ClientAISettings,
  StudentHubResponse,
  WorkspaceDashboardResponse,
} from "../../shared/types";
import {
  useOptionalGlobalAgentActions,
  useOptionalGlobalAgentShell,
} from "../agent/GlobalAgentProvider";
import { useAgentContextBridge } from "../agent/useAgentContextBridge";
import type { TutorLaunchContext } from "../components/student/SocraticTutorPanel";
import { StudentOverviewPanel } from "../components/student/StudentOverviewPanel";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { InlineErrorAlert } from "../components/ui/InlineErrorAlert";
import { CardListSkeleton, ContentFadeIn } from "../components/ui/Skeleton";

const MistakeNotebookPanel = lazy(() =>
  import("../components/student/MistakeNotebookPanel").then((m) => ({
    default: m.MistakeNotebookPanel,
  })),
);
const SocraticTutorPanel = lazy(() =>
  import("../components/student/SocraticTutorPanel").then((m) => ({
    default: m.SocraticTutorPanel,
  })),
);
const StudentAssignmentsPanel = lazy(() =>
  import("../components/student/StudentAssignmentsPanel").then((m) => ({
    default: m.StudentAssignmentsPanel,
  })),
);
const StudentProgressPanel = lazy(() =>
  import("../components/student/StudentProgressPanel").then((m) => ({
    default: m.StudentProgressPanel,
  })),
);
const TextbookLibraryPanel = lazy(() =>
  import("../components/textbooks/TextbookLibraryPanel").then((m) => ({
    default: m.TextbookLibraryPanel,
  })),
);
import { useI18n } from "../i18n/context";
import { joinClassByCode, submitStudentAssignment } from "../lib/api";
import { computeClockOffsetMs, isNonRetryableAutoSubmitError } from "../lib/assignment-draft-timer";
import { getLocalizedErrorMessage } from "../lib/errors";
import {
  computeStudentTaskCounts,
  deriveStudentMotivationalStats,
} from "../lib/student-daily-flow";
import {
  buildCrossTabAutoSubmitPayload,
  collectActiveTimedQuizzes,
  deriveClockOffsetFromAssignments,
  formatCountdownClock,
  timedQuizDraftStorageKey,
  TimedQuizSubmissionLock,
  type LiveDraftSnapshot,
  type TimedQuizAutoSubmitPhase,
  type WorkspaceTimedQuizGuardController,
} from "../lib/timed-quiz-guard";
import { isAbortError } from "../lib/useAsyncResource";
import { consumeOrFetchStudentHub } from "../lib/workspace-prefetch";

export const STUDENT_FOCUS_MODE_STORAGE_KEY = "trieduos.student.focusMode";

export function readStudentFocusModePreference(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STUDENT_FOCUS_MODE_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeStudentFocusModePreference(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (enabled) {
      window.localStorage.setItem(STUDENT_FOCUS_MODE_STORAGE_KEY, "true");
    } else {
      window.localStorage.removeItem(STUDENT_FOCUS_MODE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
}

interface StudentWorkspaceProps {
  activeTab: string;
  dashboard: WorkspaceDashboardResponse;
  aiSettings: ClientAISettings;
  onRefresh: () => Promise<void>;
  onChangeTab?: (tab: string) => void;
  pendingJoinCode?: string | null;
  onConsumeJoinCode?: () => void;
}

export function StudentWorkspace({
  activeTab,
  dashboard,
  aiSettings,
  onRefresh,
  onChangeTab,
  pendingJoinCode,
  onConsumeJoinCode,
}: StudentWorkspaceProps) {
  const { locale, t, pick } = useI18n();
  const agent = useOptionalGlobalAgentActions();
  const [hub, setHub] = useState<StudentHubResponse | null>(null);
  const [loadingHub, setLoadingHub] = useState<boolean>(true);
  const [hubError, setHubError] = useState<string | null>(null);
  const [tutorLaunchContext, setTutorLaunchContext] = useState<TutorLaunchContext | null>(null);
  const [targetAssignmentId, setTargetAssignmentId] = useState<string | null>(null);
  const [targetTextbookSelection, setTargetTextbookSelection] = useState<{
    textbookId?: string | null;
    chapterId?: string | null;
    pageNumber?: number | null;
    subjectCode?: string | null;
    autoOpenReader?: boolean;
  } | null>(null);
  const [targetMistakeViewMode, setTargetMistakeViewMode] = useState<"all" | "due" | undefined>(
    undefined,
  );
  const [focusedMistakeTarget, setFocusedMistakeTarget] = useState<{
    kind: "practice" | "mistake";
    id: string;
    label?: string;
  } | null>(null);
  const [joinCodeInput, setJoinCodeInput] = useState<string>(pendingJoinCode ?? "");
  const [joiningByLink, setJoiningByLink] = useState(false);
  const [joinLinkNotice, setJoinLinkNotice] = useState<string | null>(null);
  const [joinLinkError, setJoinLinkError] = useState<string | null>(null);
  const [persistedFocusMode, setPersistedFocusMode] = useState<boolean>(
    readStudentFocusModePreference,
  );
  const [transientFocusActive, setTransientFocusActive] = useState<boolean>(false);
  const focusMode = persistedFocusMode || transientFocusActive;

  const toggleFocusMode = useCallback(() => {
    setPersistedFocusMode((prev) => {
      const next = !prev;
      if (!next) {
        setTransientFocusActive(false);
      }
      return next;
    });
  }, []);

  const exitFocusMode = useCallback(() => {
    setPersistedFocusMode(false);
    setTransientFocusActive(false);
  }, []);

  useEffect(() => {
    writeStudentFocusModePreference(persistedFocusMode);
  }, [persistedFocusMode]);

  useEffect(() => {
    setTransientFocusActive(false);
  }, [activeTab]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (focusMode) {
      document.documentElement.dataset.studentFocusMode = "true";
    } else {
      delete document.documentElement.dataset.studentFocusMode;
    }
  }, [focusMode]);

  useEffect(() => {
    return () => {
      if (typeof document !== "undefined") {
        delete document.documentElement.dataset.studentFocusMode;
      }
    };
  }, []);

  useEffect(() => {
    if (!focusMode) return;
    function handleFocusEscape(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
      // Respect active modals, popovers, global agent drawer, or immersive mistake review
      const blockingLayer = document.querySelector(
        "[role='dialog'][aria-modal='true'], [data-testid='notification-popover'], #global-agent-drawer, [data-immersive-review-active='true']",
      );
      if (blockingLayer) return;
      e.preventDefault();
      exitFocusMode();
    }
    window.addEventListener("keydown", handleFocusEscape);
    return () => window.removeEventListener("keydown", handleFocusEscape);
  }, [exitFocusMode, focusMode]);

  useEffect(() => {
    if (pendingJoinCode) {
      setJoinCodeInput(pendingJoinCode);
    }
  }, [pendingJoinCode]);

  async function handleJoinByLinkCode() {
    const code = joinCodeInput.trim();
    if (!code) return;
    setJoiningByLink(true);
    setJoinLinkError(null);
    setJoinLinkNotice(null);
    try {
      const res = await joinClassByCode(code);
      setJoinLinkNotice(
        `${t.loop7.joinCodeBannerTitle}: ${pick(res.class.className, res.class.classNameEn)}`,
      );
      onConsumeJoinCode?.();
      await handleRefreshAll();
    } catch (err) {
      setJoinLinkError(getLocalizedErrorMessage(err, t));
    } finally {
      setJoiningByLink(false);
    }
  }

  const loadHub = useCallback(
    async (signal?: AbortSignal, forceRefresh = false) => {
      setLoadingHub(true);
      setHubError(null);
      try {
        const data = await consumeOrFetchStudentHub(dashboard.currentUser.id, signal, {
          forceRefresh,
        });
        if (signal?.aborted) return;
        setHub(data);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setHubError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      } finally {
        if (!signal?.aborted) {
          setLoadingHub(false);
        }
      }
    },
    [dashboard.currentUser.id, t],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadHub(controller.signal);
    return () => controller.abort();
  }, [loadHub]);

  async function handleRefreshAll() {
    await Promise.all([onRefresh(), loadHub(undefined, true)]);
  }

  function handleStartTutor(ctx: TutorLaunchContext) {
    if (agent) {
      const transientEntity: AgentFocusedEntity | undefined = ctx.chapterId
        ? {
            type: "chapter",
            id: ctx.chapterId,
            label: ctx.title ?? ctx.knowledgePoint ?? ctx.chapterId,
            sublabel: ctx.subject,
          }
        : ctx.assignmentId
          ? {
              type: "assignment",
              id: ctx.assignmentId,
              label: ctx.title ?? ctx.assignmentId,
              sublabel: ctx.subject,
            }
          : ctx.mistakeId
            ? {
                type: "mistake",
                id: ctx.mistakeId,
                label: ctx.knowledgePoint ?? ctx.title ?? ctx.mistakeId,
                sublabel: ctx.subject,
              }
            : undefined;
      const inlineTargetSlot =
        activeTab === "homework"
          ? "student-assignment-ai"
          : activeTab === "mistakes"
            ? "student-mistakes-ai"
            : activeTab === "overview"
              ? "student-overview-ai"
              : undefined;
      if (inlineTargetSlot) {
        const fallbackPrompt =
          locale === "en"
            ? `Guide me step-by-step on "${ctx.title ?? ctx.knowledgePoint ?? "this topic"}" without giving the final answer directly.`
            : `请用苏格拉底式启发一步步引导我思考「${ctx.title ?? ctx.knowledgePoint ?? "这道题"}」，不要直接给出最终答案。`;
        agent.triggerInlinePrompt({
          prompt: ctx.initialPrompt?.trim() || fallbackPrompt,
          autoSend: false,
          transientEntity,
          targetSlot: inlineTargetSlot,
        });
        return;
      }
    }
    setTutorLaunchContext(ctx);
    onChangeTab?.("ai-tutor");
  }

  function handleOpenAssignment(assignmentId: string) {
    setTargetAssignmentId(assignmentId);
    onChangeTab?.("homework");
  }

  function handleOpenDueMistakes() {
    setTargetMistakeViewMode("due");
    onChangeTab?.("mistakes");
  }

  const assignments = useMemo(() => hub?.assignments ?? [], [hub]);
  const taskCounts = useMemo(() => computeStudentTaskCounts(assignments), [assignments]);

  // Workspace-level cross-tab timed quiz guard (persists across tab switches & assignment switches)
  const [quizStartedAtMap, setQuizStartedAtMap] = useState<Record<string, string>>({});
  const [quizDeadlineAtMap, setQuizDeadlineAtMap] = useState<Record<string, string>>({});
  const [quizClockOffsetMs, setQuizClockOffsetMs] = useState<number>(0);
  const [quizNowTickMs, setQuizNowTickMs] = useState<number>(() => Date.now());
  const [quizAutoSubmitPhaseMap, setQuizAutoSubmitPhaseMap] = useState<
    Record<string, TimedQuizAutoSubmitPhase>
  >({});
  const [quizAutoSubmitErrorMap, setQuizAutoSubmitErrorMap] = useState<
    Record<string, string | null>
  >({});
  const [quizAutoSubmitNotice, setQuizAutoSubmitNotice] = useState<string | null>(null);
  const quizAutoSubmitPhaseRef = useRef<Record<string, TimedQuizAutoSubmitPhase>>({});
  const quizSubmissionLockRef = useRef<TimedQuizSubmissionLock>(new TimedQuizSubmissionLock());
  const liveDraftProviderRef = useRef<((assignmentId: string) => LiveDraftSnapshot | null) | null>(
    null,
  );
  const assignmentsRef = useRef(assignments);
  assignmentsRef.current = assignments;

  const setQuizAutoSubmitPhase = useCallback(
    (assignmentId: string, phase: TimedQuizAutoSubmitPhase) => {
      quizAutoSubmitPhaseRef.current[assignmentId] = phase;
      setQuizAutoSubmitPhaseMap((prev) =>
        prev[assignmentId] === phase ? prev : { ...prev, [assignmentId]: phase },
      );
    },
    [],
  );

  const clearQuizAutoSubmitError = useCallback((assignmentId: string) => {
    setQuizAutoSubmitErrorMap((prev) =>
      prev[assignmentId] == null ? prev : { ...prev, [assignmentId]: null },
    );
  }, []);

  const registerStartedAttempt = useCallback(
    (params: {
      assignmentId: string;
      startedAt: string;
      deadlineAt?: string | null;
      serverNow?: string | null;
    }) => {
      setQuizStartedAtMap((prev) => ({ ...prev, [params.assignmentId]: params.startedAt }));
      if (params.deadlineAt) {
        setQuizDeadlineAtMap((prev) => ({ ...prev, [params.assignmentId]: params.deadlineAt! }));
      }
      const nextOffset = computeClockOffsetMs(params.serverNow);
      if (nextOffset !== null) {
        setQuizClockOffsetMs(nextOffset);
      }
      setQuizAutoSubmitPhase(params.assignmentId, "idle");
      clearQuizAutoSubmitError(params.assignmentId);
      setQuizNowTickMs(Date.now());
    },
    [clearQuizAutoSubmitError, setQuizAutoSubmitPhase],
  );

  const registerLiveDraftProvider = useCallback(
    (provider: ((assignmentId: string) => LiveDraftSnapshot | null) | null) => {
      liveDraftProviderRef.current = provider;
    },
    [],
  );

  // Calibrate server clock offset from hub assignments
  useEffect(() => {
    const offset = deriveClockOffsetFromAssignments(assignments);
    if (offset !== null) {
      setQuizClockOffsetMs(offset);
    }
  }, [assignments]);

  const activeTimedQuizzes = useMemo(
    () =>
      collectActiveTimedQuizzes({
        assignments,
        startedAtMap: quizStartedAtMap,
        deadlineAtMap: quizDeadlineAtMap,
        clockOffsetMs: quizClockOffsetMs,
        localNowMs: quizNowTickMs,
      }),
    [assignments, quizStartedAtMap, quizDeadlineAtMap, quizClockOffsetMs, quizNowTickMs],
  );

  const hasActiveTimedQuizzes = activeTimedQuizzes.length > 0;

  // Keep global exam AI lock active across all tabs whenever any timed quiz is in progress
  const primaryActiveQuiz = activeTimedQuizzes[0] ?? null;
  useEffect(() => {
    if (!agent) return;
    if (primaryActiveQuiz) {
      agent.setExamLockState({
        locked: true,
        assignmentId: primaryActiveQuiz.assignment.id,
        assignmentTitle: pick(
          primaryActiveQuiz.assignment.titleZh,
          primaryActiveQuiz.assignment.titleEn,
        ),
      });
    } else {
      agent.setExamLockState({ locked: false });
    }
  }, [agent, primaryActiveQuiz, pick]);

  useEffect(() => {
    return () => {
      agent?.setExamLockState({ locked: false });
    };
  }, [agent]);

  const handleRefreshAllRef = useRef(handleRefreshAll);
  handleRefreshAllRef.current = handleRefreshAll;

  const triggerWorkspaceAutoSubmit = useCallback(
    async (assignmentId: string, options?: { manualRetry?: boolean }) => {
      const currentPhase = quizAutoSubmitPhaseRef.current[assignmentId] ?? "idle";
      if (options?.manualRetry) {
        if (currentPhase !== "failed" && currentPhase !== "idle") return;
      } else if (currentPhase !== "idle") {
        return;
      }

      const target = assignmentsRef.current.find((a) => a.id === assignmentId);
      if (!target) return;
      if (
        target.submissionStatus === "graded" ||
        target.submissionStatus === "submitted" ||
        target.submissionStatus === "late"
      ) {
        setQuizAutoSubmitPhase(assignmentId, "submitted");
        clearQuizAutoSubmitError(assignmentId);
        return;
      }

      if (!quizSubmissionLockRef.current.tryAcquire(assignmentId)) {
        return;
      }

      setQuizAutoSubmitPhase(assignmentId, "submitting");
      clearQuizAutoSubmitError(assignmentId);
      try {
        const liveDraft = liveDraftProviderRef.current?.(assignmentId) ?? null;
        const payload = buildCrossTabAutoSubmitPayload({
          assignment: target,
          userId: dashboard.currentUser.id,
          liveDraft,
        });
        await submitStudentAssignment(assignmentId, payload);
        try {
          if (typeof window !== "undefined") {
            window.localStorage.removeItem(
              timedQuizDraftStorageKey(dashboard.currentUser.id, assignmentId),
            );
          }
        } catch {
          // ignore storage cleanup errors
        }
        setQuizAutoSubmitPhase(assignmentId, "submitted");
        setQuizAutoSubmitNotice(
          locale === "en"
            ? `Time expired — "${pick(target.titleZh, target.titleEn)}" was auto-submitted.`
            : `限时测验《${pick(target.titleZh, target.titleEn)}》倒计时结束，系统已自动交卷。`,
        );
        await handleRefreshAllRef.current();
      } catch (err) {
        if (isNonRetryableAutoSubmitError(err)) {
          setQuizAutoSubmitPhase(assignmentId, "submitted");
          clearQuizAutoSubmitError(assignmentId);
          await handleRefreshAllRef.current();
        } else {
          // Preserve localStorage draft and surface explicit retry entry
          setQuizAutoSubmitPhase(assignmentId, "failed");
          const msg = getLocalizedErrorMessage(err, t);
          setQuizAutoSubmitErrorMap((prev) => ({
            ...prev,
            [assignmentId]:
              locale === "en"
                ? `Auto-submit failed (${msg}). Your local draft is preserved — click "Retry Submit" to try again.`
                : `自动交卷失败（${msg}），本地草稿已保留，请点击“重新交卷”重试。`,
          }));
        }
      } finally {
        quizSubmissionLockRef.current.release(assignmentId);
      }
    },
    [clearQuizAutoSubmitError, dashboard.currentUser.id, locale, pick, setQuizAutoSubmitPhase, t],
  );

  // Global 1-second ticker across all workspace tabs
  useEffect(() => {
    if (!hasActiveTimedQuizzes) return;
    setQuizNowTickMs(Date.now());
    const interval = window.setInterval(() => {
      setQuizNowTickMs(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [hasActiveTimedQuizzes]);

  // Trigger auto-submit when any active timed quiz reaches 0 remaining seconds
  useEffect(() => {
    for (const entry of activeTimedQuizzes) {
      const phase = quizAutoSubmitPhaseRef.current[entry.assignment.id] ?? "idle";
      if (
        entry.remainingSec === 0 &&
        phase === "idle" &&
        !quizSubmissionLockRef.current.isLocked(entry.assignment.id)
      ) {
        void triggerWorkspaceAutoSubmit(entry.assignment.id);
      }
    }
  }, [activeTimedQuizzes, triggerWorkspaceAutoSubmit]);

  const timedQuizGuardController = useMemo<WorkspaceTimedQuizGuardController>(
    () => ({
      startedAtMap: quizStartedAtMap,
      deadlineAtMap: quizDeadlineAtMap,
      clockOffsetMs: quizClockOffsetMs,
      activeQuizzes: activeTimedQuizzes,
      autoSubmitPhaseMap: quizAutoSubmitPhaseMap,
      autoSubmitErrorMap: quizAutoSubmitErrorMap,
      submissionLock: quizSubmissionLockRef.current,
      registerStartedAttempt,
      setAutoSubmitPhase: setQuizAutoSubmitPhase,
      clearAutoSubmitError: clearQuizAutoSubmitError,
      triggerAutoSubmit: triggerWorkspaceAutoSubmit,
      registerLiveDraftProvider,
    }),
    [
      quizStartedAtMap,
      quizDeadlineAtMap,
      quizClockOffsetMs,
      activeTimedQuizzes,
      quizAutoSubmitPhaseMap,
      quizAutoSubmitErrorMap,
      registerStartedAttempt,
      setQuizAutoSubmitPhase,
      clearQuizAutoSubmitError,
      triggerWorkspaceAutoSubmit,
      registerLiveDraftProvider,
    ],
  );

  const studentAgentContext = useMemo(() => {
    const entities: AgentFocusedEntity[] = [];
    const focusedAsg =
      (targetAssignmentId ? assignments.find((a) => a.id === targetAssignmentId) : undefined) ??
      assignments.find((a) => a.submissionStatus === "returned") ??
      assignments.find((a) => a.submissionStatus === "pending") ??
      assignments[0];
    if (focusedAsg) {
      entities.push({
        type: "assignment",
        id: focusedAsg.id,
        label: pick(focusedAsg.titleZh, focusedAsg.titleEn),
        sublabel: pick(focusedAsg.courseNameZh, focusedAsg.courseNameEn),
      });
    }
    if (focusedMistakeTarget) {
      entities.push({
        type: focusedMistakeTarget.kind,
        id: focusedMistakeTarget.id,
        label: focusedMistakeTarget.label || focusedMistakeTarget.id,
      });
    }
    return {
      entities,
      summary: `当前待处理作业 ${taskCounts.pendingCount} 项`,
    };
  }, [assignments, focusedMistakeTarget, pick, targetAssignmentId, taskCounts.pendingCount]);

  const handleStudentWorkspaceAction = useCallback(
    (action: import("../lib/agent-store").AgentWorkspaceAction): boolean | void => {
      const formKey = action.targetFormKey?.trim();
      const targetTab = action.targetTab?.trim();

      if (action.type === "prefillForm") {
        if (formKey === "student_mistake") {
          onChangeTab?.("mistakes");
        } else if (targetTab) {
          onChangeTab?.(targetTab);
        }
        return false;
      }

      if (action.type === "focusEntity") {
        if (action.entity?.type === "assignment" && action.entity.id) {
          setTargetAssignmentId(action.entity.id);
          onChangeTab?.("homework");
          return true;
        }
        const practiceId =
          action.entity?.type === "practice" && action.entity.id
            ? action.entity.id
            : typeof action.draftValues?.practiceId === "string"
              ? action.draftValues.practiceId.trim()
              : "";
        if (practiceId) {
          setFocusedMistakeTarget({
            kind: "practice",
            id: practiceId,
            label: action.entity?.label || action.label,
          });
          setTargetMistakeViewMode("all");
          onChangeTab?.("mistakes");
          return true;
        }
        const mistakeId =
          action.entity?.type === "mistake" && action.entity.id
            ? action.entity.id
            : typeof action.draftValues?.mistakeId === "string"
              ? action.draftValues.mistakeId.trim()
              : "";
        if (action.entity?.type === "mistake" || mistakeId) {
          if (mistakeId) {
            setFocusedMistakeTarget({
              kind: "mistake",
              id: mistakeId,
              label: action.entity?.label || action.label,
            });
          }
          setTargetMistakeViewMode("all");
          onChangeTab?.("mistakes");
          return true;
        }
      }

      if (action.type === "navigate" && targetTab) {
        onChangeTab?.(targetTab);
        return true;
      }
      return false;
    },
    [onChangeTab],
  );

  useAgentContextBridge("student-workspace", studentAgentContext, {
    onWorkspaceAction: handleStudentWorkspaceAction,
  });
  const pendingCount = hub ? taskCounts.pendingCount : dashboard.stats.secondaryCount;

  // Real multi-source daily streak and same-day goal progress from backend GetStudentHub
  const motivational = useMemo(
    () =>
      deriveStudentMotivationalStats(hub, assignments, pick, {
        badgeTopSubject: t.student.badgeTopSubject,
        badgeConsistent: t.student.badgeConsistent,
      }),
    [assignments, hub, pick, t.student.badgeConsistent, t.student.badgeTopSubject],
  );

  const hour = new Date().getHours();
  const greetingPrefix =
    hour < 12
      ? t.student.greetingPrefixMorning
      : hour < 18
        ? t.student.greetingPrefixAfternoon
        : t.student.greetingPrefixEvening;
  const studentDisplayName = pick(
    dashboard.currentUser.displayName,
    dashboard.currentUser.displayNameEn,
  );

  const isOverview = activeTab === "overview";
  const ringCircumference = 2 * Math.PI * 20; // ~125.66
  const ringOffset =
    ringCircumference * (1 - (motivational.isEmptyGoal ? 1 : motivational.ratio));

  const subTabTitle: Record<string, string> = {
    textbooks: t.nav.student.textbooks,
    homework: t.nav.student.homework,
    mistakes: t.nav.student.mistakes,
    "ai-tutor": t.nav.student.aiTutor,
    progress: t.nav.student.progress,
  };
  const currentFocusTitle = isOverview
    ? t.nav.student.overview
    : subTabTitle[activeTab] ?? t.student.welcomeTitle;

  return (
    <div className={focusMode ? "space-y-3" : "space-y-5"}>
      {/* Global Cross-Tab Timed Quiz Guard Floating Bar */}
      {activeTimedQuizzes.length > 0 && (
        <section
          data-testid="workspace-timed-quiz-guard"
          aria-live="polite"
          className="sticky top-2 z-30 space-y-2"
        >
          {activeTimedQuizzes.map((entry) => {
            const asg = entry.assignment;
            const phase = quizAutoSubmitPhaseMap[asg.id] ?? "idle";
            const autoErr = quizAutoSubmitErrorMap[asg.id];
            const isFailed = phase === "failed";
            const isSubmitting = phase === "submitting";
            const isUrgent = isFailed || entry.alertLevel === "warn1m" || entry.alertLevel === "expired";
            const isWarn5m = !isUrgent && entry.alertLevel === "warn5m";
            const quizTitle = pick(asg.titleZh, asg.titleEn);

            const toneClasses = isUrgent
              ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
              : isWarn5m
                ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                : "border-[var(--role-border)] bg-[var(--surface-elevated)] text-[var(--ink-primary)]";

            return (
              <div
                key={asg.id}
                data-testid={`workspace-timed-quiz-banner-${asg.id}`}
                data-alert-level={entry.alertLevel}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-2.5 text-xs shadow-sm backdrop-blur-md ${toneClasses}`}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                      isUrgent
                        ? "bg-[var(--tone-danger-ink)]/15 text-[var(--tone-danger-ink)]"
                        : isWarn5m
                          ? "bg-[var(--tone-warning-ink)]/15 text-[var(--tone-warning-ink)]"
                          : "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                    }`}
                  >
                    {isUrgent || isWarn5m ? (
                      <AlertTriangle className="h-4 w-4" />
                    ) : (
                      <Clock className="h-4 w-4" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-semibold">{quizTitle}</span>
                      <span
                        data-testid={`workspace-timed-quiz-clock-${asg.id}`}
                        className="inline-flex items-center rounded-md bg-[var(--surface-card)] px-2 py-0.5 font-mono text-xs font-bold tabular-nums text-[var(--ink-primary)] shadow-2xs"
                      >
                        {formatCountdownClock(entry.remainingSec)}
                      </span>
                      {entry.alertLevel === "warn5m" && !isFailed && (
                        <span className="rounded-full bg-[var(--tone-warning-ink)]/15 px-2 py-0.5 text-xs font-semibold">
                          {locale === "en" ? "Under 5 min left" : "剩余不足 5 分钟"}
                        </span>
                      )}
                      {entry.alertLevel === "warn1m" && !isFailed && (
                        <span className="rounded-full bg-[var(--tone-danger-ink)]/15 px-2 py-0.5 text-xs font-semibold">
                          {locale === "en"
                            ? "Under 1 min — auto-submit soon"
                            : "剩余不足 1 分钟，即将自动交卷"}
                        </span>
                      )}
                      {isSubmitting && (
                        <span className="font-semibold">
                          {locale === "en" ? "Auto-submitting..." : "正在自动交卷…"}
                        </span>
                      )}
                    </div>
                    {isFailed && autoErr && (
                      <p className="mt-0.5 text-xs font-medium">{autoErr}</p>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {isFailed && (
                    <button
                      type="button"
                      data-testid={`workspace-timed-quiz-retry-${asg.id}`}
                      onClick={() =>
                        void triggerWorkspaceAutoSubmit(asg.id, { manualRetry: true })
                      }
                      className="inline-flex items-center gap-1 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-700"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>{locale === "en" ? "Retry Submit" : "重新交卷"}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid={`workspace-timed-quiz-jump-${asg.id}`}
                    onClick={() => handleOpenAssignment(asg.id)}
                    className="inline-flex items-center gap-1 rounded-xl bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)]"
                  >
                    <span>{locale === "en" ? "Return to Quiz" : "返回测验"}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      )}

      {quizAutoSubmitNotice && (
        <section
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-4 py-2.5 text-xs font-medium text-[var(--tone-success-ink)]"
        >
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {quizAutoSubmitNotice}
          </span>
          <button
            type="button"
            onClick={() => setQuizAutoSubmitNotice(null)}
            className="rounded-lg p-1 hover:bg-black/5"
            aria-label={t.common.dismiss}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </section>
      )}

      {/* URL ?joinCode= Auto-Prefill Banner */}
      {(pendingJoinCode || joinLinkNotice) && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-5 py-3.5 shadow-2xs">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white">
              <Link2 className="h-4 w-4" />
            </span>
            <div>
              <p className="text-sm font-semibold text-emerald-950">
                {t.loop7.joinCodeBannerTitle}
              </p>
              <p className="text-xs text-emerald-800">{t.loop7.joinCodeBannerDesc}</p>
              {joinLinkNotice && (
                <p className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {joinLinkNotice}
                </p>
              )}
              {joinLinkError && (
                <p className="mt-1 text-xs font-medium text-rose-600">{joinLinkError}</p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {pendingJoinCode && (
              <>
                <input
                  type="text"
                  value={joinCodeInput}
                  onChange={(e) => setJoinCodeInput(e.target.value)}
                  className="w-36 rounded-xl border border-emerald-300 bg-[var(--surface-input)] px-3 py-1.5 font-mono text-xs font-bold text-emerald-900"
                />
                <button
                  type="button"
                  disabled={joiningByLink || !joinCodeInput.trim()}
                  onClick={() => void handleJoinByLinkCode()}
                  className="rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                >
                  {joiningByLink ? t.student.joiningClass : t.loop7.joinCodeConfirmBtn}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setJoinLinkNotice(null);
                setJoinLinkError(null);
                onConsumeJoinCode?.();
              }}
              className="rounded-lg p-1 text-emerald-700 hover:bg-emerald-100"
              aria-label={t.common.dismiss}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </section>
      )}

      {/* Slim Focus Strip (Focus Mode) vs Compact Motivational Header (Overview) vs Lightweight Sub-Page Header */}
      {focusMode ? (
        <section
          data-testid="student-focus-strip"
          aria-label={locale === "en" ? "Focus Mode Strip" : "专注模式状态栏"}
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--role-border)] bg-[var(--surface-card)] px-4 py-2 shadow-2xs print-hidden"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]">
              <span
                className="h-2 w-2 rounded-full bg-[var(--role-primary)]"
                aria-hidden="true"
              />
              {locale === "en" ? "Focus Mode" : "专注模式"}
            </span>
            <h1 className="truncate text-sm font-bold tracking-tight text-[var(--ink-primary)]">
              {currentFocusTitle}
            </h1>
          </div>
          <div className="flex items-center gap-2.5">
            <span className="hidden text-xs text-[var(--ink-muted)] sm:inline">
              {locale === "en" ? "Press Esc to exit" : "按 Esc 快速退出"}
            </span>
            <button
              type="button"
              data-testid="student-focus-exit-btn"
              onClick={exitFocusMode}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-primary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] sm:min-h-0 sm:px-2.5 sm:py-1"
            >
              <Minimize2 className="h-3.5 w-3.5" />
              <span>{locale === "en" ? "Exit Focus" : "退出专注模式"}</span>
            </button>
          </div>
        </section>
      ) : isOverview ? (
        <section
          data-testid="student-overview-header"
          className="flex flex-col justify-between gap-4 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-4 shadow-2xs sm:px-6 lg:flex-row lg:items-center"
        >
          {/* Left: Personalized Warm Greeting + Streak & 7-Day Check-in Strip */}
          <div className="min-w-0 flex-1 space-y-2.5">
            <div className="flex flex-col gap-0.5 sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-x-2">
              <h1 className="text-lg font-bold tracking-tight text-[var(--ink-primary)] sm:text-xl">
                {greetingPrefix}
                {locale === "en" ? ", " : "，"}
                {studentDisplayName}
              </h1>
              <p className="text-xs font-medium text-[var(--ink-secondary)] sm:text-sm">
                {t.student.greetingEncourage}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="student-streak-badge"
                className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold tabular-nums ${
                  motivational.checkedInToday
                    ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                    : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
                }`}
              >
                <Flame
                  className={`h-3.5 w-3.5 ${
                    motivational.checkedInToday
                      ? "text-[var(--tone-warning-ink)]"
                      : "text-[var(--ink-muted)]"
                  }`}
                />
                {t.student.streakLabel.replace("{days}", String(motivational.streakDays))}
                {motivational.checkedInToday && (
                  <span className="ml-0.5 text-xs font-bold">
                    · {locale === "en" ? "Lit today" : "今日已点亮"}
                  </span>
                )}
              </span>
              {motivational.streakProtected && (
                <span
                  data-testid="student-streak-protection-hint"
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2.5 py-1 text-xs font-medium text-[var(--tone-info-ink)]"
                >
                  <Sparkles className="h-3 w-3" />
                  {locale === "en"
                    ? "Streak protected · Finish 1 task to light today's flame"
                    : "连胜保护中 · 完成 1 项任务点亮今日火焰"}
                </span>
              )}
              {motivational.badges.map((badge, idx) => (
                <span
                  key={badge}
                  className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${
                    idx === 0
                      ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                      : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
                  }`}
                >
                  {badge}
                </span>
              ))}
            </div>

            {/* 7-Day Check-in Activity Strip */}
            <div
              data-testid="student-checkin-strip"
              className="flex flex-wrap items-center gap-1.5 pt-0.5"
              aria-label={locale === "en" ? "Last 7 days study check-in" : "近 7 天学习打卡轨迹"}
            >
              {motivational.last7DaysCheckin.map((day) => {
                const shortDowZh: Record<string, string> = {
                  Mon: "一",
                  Tue: "二",
                  Wed: "三",
                  Thu: "四",
                  Fri: "五",
                  Sat: "六",
                  Sun: "日",
                };
                const shortLabel =
                  locale === "en"
                    ? day.dayOfWeek.slice(0, 2)
                    : shortDowZh[day.dayOfWeek] ?? day.dayOfWeek;
                return (
                  <div
                    key={day.dateKey}
                    title={`${day.dateKey} · ${
                      day.checkedIn
                        ? locale === "en"
                          ? "Checked in"
                          : "已打卡"
                        : day.isToday
                          ? locale === "en"
                            ? "Pending today"
                            : "今日待点亮"
                          : locale === "en"
                            ? "No activity"
                            : "未打卡"
                    }`}
                    className="flex flex-col items-center gap-0.5"
                  >
                    <span
                      className={`flex h-6 w-6 items-center justify-center rounded-full border text-xs font-bold transition ${
                        day.checkedIn
                          ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                          : day.isToday
                            ? "border-dashed border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                            : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-muted)]"
                      }`}
                    >
                      {day.checkedIn ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : day.isToday ? (
                        <Flame className="h-3 w-3" />
                      ) : (
                        shortLabel
                      )}
                    </span>
                    <span className="text-xs leading-none text-[var(--ink-muted)]">
                      {day.isToday ? (locale === "en" ? "Today" : "今") : shortLabel}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Daily Goal Ring + Compact Tabular Metrics */}
          <div className="flex flex-wrap items-center gap-4 sm:gap-6">
            <div className="flex items-center gap-3">
              <div
                data-testid="student-daily-goal-ring"
                className={`relative flex h-12 w-12 shrink-0 items-center justify-center ${
                  motivational.isGoalCompleted ? "goal-celebrate-ring" : ""
                }`}
              >
                <svg className="h-12 w-12 -rotate-90" viewBox="0 0 48 48" aria-hidden="true">
                  <circle
                    cx="24"
                    cy="24"
                    r="20"
                    fill="none"
                    stroke="var(--chart-grid)"
                    strokeWidth="4.5"
                  />
                  <circle
                    cx="24"
                    cy="24"
                    r="20"
                    fill="none"
                    stroke={
                      motivational.isGoalCompleted || motivational.isEmptyGoal
                        ? "var(--tone-success-ink)"
                        : "var(--role-primary)"
                    }
                    strokeWidth="4.5"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringOffset}
                    className="transition-[stroke-dashoffset] duration-300"
                  />
                </svg>
                {motivational.isEmptyGoal || motivational.isGoalCompleted ? (
                  <CheckCircle2 className="absolute h-5 w-5 text-[var(--tone-success-ink)]" />
                ) : (
                  <span className="absolute text-xs font-bold text-[var(--role-soft-ink)] tabular-nums">
                    {motivational.doneGoal}/{motivational.totalGoal}
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-[var(--ink-muted)]">
                  {t.student.dailyGoalLabel}
                </p>
                {motivational.isEmptyGoal ? (
                  <div className="space-y-1">
                    <p
                      data-testid="student-empty-goal-label"
                      className="text-sm font-bold text-[var(--tone-success-ink)]"
                    >
                      {locale === "en" ? "All must-dos cleared" : "今日必做已清空"}
                    </p>
                    {onChangeTab && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onChangeTab("mistakes")}
                          className="text-xs font-semibold text-[var(--role-soft-ink)] hover:underline"
                        >
                          {locale === "en" ? "Review mistakes" : "复习错题"}
                        </button>
                        <span className="text-xs text-[var(--ink-muted)]">·</span>
                        <button
                          type="button"
                          onClick={() => onChangeTab("textbooks")}
                          className="text-xs font-semibold text-[var(--role-soft-ink)] hover:underline"
                        >
                          {locale === "en" ? "Preview textbooks" : "预习教材"}
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--ink-primary)] tabular-nums">
                    <span>
                      {t.student.dailyGoalCompleted
                        .replace("{done}", String(motivational.doneGoal))
                        .replace("{total}", String(motivational.totalGoal))}
                    </span>
                    {motivational.isGoalCompleted && (
                      <span
                        data-testid="student-goal-completed-badge"
                        className="inline-flex items-center gap-0.5 rounded-full bg-[var(--tone-success-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--tone-success-ink)]"
                      >
                        <Sparkles className="h-3 w-3" />
                        {locale === "en" ? "Goal met!" : "已达成"}
                      </span>
                    )}
                  </p>
                )}
              </div>
            </div>

            <div className="hidden h-8 w-px bg-[var(--surface-border)] sm:block" />

            <div className="flex items-center gap-5">
              <div>
                <p className="text-xs text-[var(--ink-muted)]">{t.student.statCourses}</p>
                <p className="text-lg font-bold text-[var(--ink-primary)] tabular-nums">
                  {dashboard.stats.primaryCount}
                </p>
              </div>
              <div>
                <p className="text-xs text-[var(--ink-muted)]">{t.student.statAvgScore}</p>
                <p className="text-lg font-bold text-[var(--role-soft-ink)] tabular-nums">
                  {dashboard.stats.tertiaryValue}
                </p>
              </div>
            </div>

            <button
              type="button"
              data-testid="student-focus-mode-toggle"
              aria-pressed={focusMode}
              onClick={toggleFocusMode}
              title={locale === "en" ? "Enter Focus Mode (Esc to exit)" : "开启专注模式（按 Esc 退出）"}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-3.5 py-2 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] sm:min-h-0 sm:px-3 sm:py-1.5"
            >
              <Focus className="h-3.5 w-3.5" />
              <span>{locale === "en" ? "Focus Mode" : "专注模式"}</span>
            </button>
          </div>
        </section>
      ) : (
        <section
          data-testid="student-subpage-header"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2.5 shadow-2xs"
        >
          <div className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
              <Sparkles className="h-4 w-4" />
            </span>
            <h1 className="text-sm font-bold tracking-tight text-[var(--ink-primary)] sm:text-base">
              {subTabTitle[activeTab] ?? t.student.welcomeTitle}
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium tabular-nums">
            <span className="rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-0.5 text-[var(--tone-warning-ink)]">
              {t.student.statPendingHomework}: {pendingCount}
            </span>
            <span className="rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-[var(--role-soft-ink)]">
              {t.student.statAvgScore}: {dashboard.stats.tertiaryValue}
            </span>
            <button
              type="button"
              data-testid="student-focus-mode-toggle"
              aria-pressed={focusMode}
              onClick={toggleFocusMode}
              title={locale === "en" ? "Enter Focus Mode (Esc to exit)" : "开启专注模式（按 Esc 退出）"}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] sm:min-h-0 sm:px-2.5 sm:py-0.5"
            >
              <Focus className="h-3.5 w-3.5" />
              <span>{locale === "en" ? "Focus Mode" : "专注模式"}</span>
            </button>
          </div>
        </section>
      )}

      {hubError && (
        <InlineErrorAlert
          message={hubError}
          retryLabel={t.common.retry}
          onRetry={() => void loadHub()}
        />
      )}

      <ErrorBoundary
        key={activeTab}
        resetKeys={[locale, activeTab]}
        onReset={() => void handleRefreshAll()}
      >
      <div className="k12-tab-enter">
      {activeTab === "overview" && (
        <StudentOverviewPanel
          dashboard={dashboard}
          hub={hub}
          loadingHub={loadingHub}
          onRefresh={handleRefreshAll}
          onOpenTab={(tab) => onChangeTab?.(tab)}
          onOpenDueMistakes={handleOpenDueMistakes}
          onOpenAssignment={handleOpenAssignment}
          onStartTutor={handleStartTutor}
        />
      )}

      {activeTab === "textbooks" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <ContentFadeIn>
            <TextbookLibraryPanel
            role="student"
            currentUserId={dashboard.currentUser.id}
            initialTextbookId={targetTextbookSelection?.textbookId}
            initialChapterId={targetTextbookSelection?.chapterId}
            initialPageNumber={targetTextbookSelection?.pageNumber}
            initialSubjectCode={targetTextbookSelection?.subjectCode}
            autoOpenReader={targetTextbookSelection?.autoOpenReader}
            onConsumeInitialSelection={() => setTargetTextbookSelection(null)}
            onStartTutor={({ textbook, chapter, knowledgePoint }) => {
              const tbTitle = pick(textbook.titleZh, textbook.titleEn);
              const chTitle = pick(chapter.titleZh, chapter.titleEn);
              const chLabel = chapter.code ? `${chapter.code} ${chTitle}` : chTitle;
              handleStartTutor({
                subject: pick(textbook.subjectZh, textbook.subjectEn),
                title: `${tbTitle} · ${chLabel}`,
                textbookId: textbook.id,
                chapterId: chapter.id,
                knowledgePoint: knowledgePoint ?? chapter.keyPoints[0] ?? chTitle,
                initialPrompt:
                  locale === "en"
                    ? `I want to study "${chLabel}" from "${tbTitle}". Please guide me through its core concepts using Socratic questions.`
                    : `我想学习《${textbook.titleZh}》中的「${chapter.code ? `${chapter.code} ` : ""}${chapter.titleZh}」，请用苏格拉底启发式提问带我理解这一章的核心知识点。`,
              });
            }}
          />
          </ContentFadeIn>
        </Suspense>
      )}

      {activeTab === "homework" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <ContentFadeIn>
            <StudentAssignmentsPanel
              currentUserId={dashboard.currentUser.id}
              assignments={assignments}
              loading={loadingHub}
              initialAssignmentId={targetAssignmentId}
              onConsumeInitialAssignment={() => setTargetAssignmentId(null)}
              onRefresh={handleRefreshAll}
              onStartTutor={handleStartTutor}
              timedQuizGuard={timedQuizGuardController}
            />
          </ContentFadeIn>
        </Suspense>
      )}

      {activeTab === "mistakes" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <ContentFadeIn>
            {focusedMistakeTarget && (
              <div
                data-testid="student-mistake-focus-banner"
                data-focus-kind={focusedMistakeTarget.kind}
                data-focus-id={focusedMistakeTarget.id}
                className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3.5 py-2 text-xs text-[var(--role-soft-ink)]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate font-medium">
                    {focusedMistakeTarget.kind === "practice"
                      ? locale === "en"
                        ? `Focused practice set: ${focusedMistakeTarget.label || focusedMistakeTarget.id}`
                        : `已定位专项练习：${focusedMistakeTarget.label || focusedMistakeTarget.id}`
                      : locale === "en"
                        ? `Focused mistake item: ${focusedMistakeTarget.label || focusedMistakeTarget.id}`
                        : `已定位目标错题：${focusedMistakeTarget.label || focusedMistakeTarget.id}`}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setFocusedMistakeTarget(null)}
                  className="shrink-0 rounded-md p-1 hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  aria-label={locale === "en" ? "Dismiss focus notice" : "关闭定位提示"}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            <MistakeNotebookPanel
              assignments={assignments}
              aiSettings={aiSettings}
              initialViewMode={targetMistakeViewMode}
              onConsumeInitialViewMode={() => setTargetMistakeViewMode(undefined)}
              onRefresh={handleRefreshAll}
              onStartTutor={handleStartTutor}
              onOpenTextbookPage={({ textbookId, chapterId, pageNumber, subjectCode }) => {
                setTargetTextbookSelection({
                  textbookId,
                  chapterId: chapterId ?? null,
                  pageNumber: pageNumber ?? null,
                  subjectCode: subjectCode ?? null,
                  autoOpenReader: true,
                });
                onChangeTab?.("textbooks");
              }}
              focusMode={focusMode}
              onSetTransientFocusMode={setTransientFocusActive}
            />
          </ContentFadeIn>
        </Suspense>
      )}

      {activeTab === "ai-tutor" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <ContentFadeIn>
            <SocraticTutorTabBridge
              courses={dashboard.courses}
              assignments={assignments}
              aiSettings={aiSettings}
              launchContext={tutorLaunchContext}
              onConsumeLaunchContext={() => setTutorLaunchContext(null)}
              onSessionChange={agent?.setSharedTutorSessionId}
              focusMode={focusMode}
            />
          </ContentFadeIn>
        </Suspense>
      )}

      {activeTab === "progress" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <ContentFadeIn>
            <StudentProgressPanel
              knowledgeMastery={hub?.knowledgeMastery}
              onOpenMistakes={() => onChangeTab?.("mistakes")}
              onPracticeWeakPoint={(item) => {
                if (item.textbookId || item.chapterId) {
                  setTargetTextbookSelection({
                    textbookId: item.textbookId ?? null,
                    chapterId: item.chapterId ?? null,
                    subjectCode: item.subjectCode ?? null,
                    autoOpenReader: Boolean(item.textbookId),
                  });
                  onChangeTab?.("textbooks");
                  return;
                }
                if (item.nodeId) {
                  setFocusedMistakeTarget({
                    kind: "practice",
                    id: item.nodeId,
                    label: pick(item.titleZh, item.titleEn),
                  });
                  setTargetMistakeViewMode("due");
                  onChangeTab?.("mistakes");
                  return;
                }
                if (item.subjectCode) {
                  setTargetTextbookSelection({
                    textbookId: null,
                    chapterId: null,
                    subjectCode: item.subjectCode,
                    autoOpenReader: false,
                  });
                  onChangeTab?.("textbooks");
                  return;
                }
                onChangeTab?.("mistakes");
              }}
              onOpenTextbookChapter={({ textbookId, chapterId, subjectCode }) => {
                setTargetTextbookSelection({
                  textbookId: textbookId ?? null,
                  chapterId: chapterId ?? null,
                  subjectCode: subjectCode ?? null,
                  autoOpenReader: Boolean(textbookId),
                });
                onChangeTab?.("textbooks");
              }}
              onStartTutor={handleStartTutor}
            />
          </ContentFadeIn>
        </Suspense>
      )}
      </div>
      </ErrorBoundary>
    </div>
  );
}

function SocraticTutorTabBridge({
  courses,
  assignments,
  aiSettings,
  launchContext,
  onConsumeLaunchContext,
  onSessionChange,
  focusMode,
}: {
  courses: WorkspaceDashboardResponse["courses"];
  assignments: StudentHubResponse["assignments"];
  aiSettings: ClientAISettings;
  launchContext: TutorLaunchContext | null;
  onConsumeLaunchContext: () => void;
  onSessionChange?: (sessionId: string | null) => void;
  focusMode?: boolean;
}) {
  const agentShell = useOptionalGlobalAgentShell();
  return (
    <SocraticTutorPanel
      courses={courses}
      assignments={assignments}
      aiSettings={aiSettings}
      launchContext={launchContext}
      onConsumeLaunchContext={onConsumeLaunchContext}
      initialSessionId={agentShell?.sharedTutorSessionId}
      onSessionChange={onSessionChange}
      focusMode={focusMode}
    />
  );
}
