import { CheckCircle2, Flame, Focus, Link2, Minimize2, Sparkles, X, Zap } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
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
import { joinClassByCode } from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import {
  computeStudentTaskCounts,
  deriveStudentMotivationalStats,
} from "../lib/student-daily-flow";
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
    subjectCode?: string | null;
  } | null>(null);
  const [targetMistakeViewMode, setTargetMistakeViewMode] = useState<"all" | "due" | undefined>(
    undefined,
  );
  const [joinCodeInput, setJoinCodeInput] = useState<string>(pendingJoinCode ?? "");
  const [joiningByLink, setJoiningByLink] = useState(false);
  const [joinLinkNotice, setJoinLinkNotice] = useState<string | null>(null);
  const [joinLinkError, setJoinLinkError] = useState<string | null>(null);
  const [focusMode, setFocusMode] = useState<boolean>(readStudentFocusModePreference);

  const toggleFocusMode = useCallback(() => {
    setFocusMode((prev) => !prev);
  }, []);

  useEffect(() => {
    writeStudentFocusModePreference(focusMode);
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
      setFocusMode(false);
    }
    window.addEventListener("keydown", handleFocusEscape);
    return () => window.removeEventListener("keydown", handleFocusEscape);
  }, [focusMode]);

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
      agent.openDrawer({
        mode: "socratic",
        socraticContext: ctx,
        transientEntity,
      });
      return;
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
    return {
      entities,
      summary: `当前待处理作业 ${taskCounts.pendingCount} 项`,
    };
  }, [assignments, pick, targetAssignmentId, taskCounts.pendingCount]);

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
        if (action.entity?.type === "mistake") {
          onChangeTab?.("mistakes");
          return false;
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
      {/* URL ?joinCode= Auto-Prefill Banner */}
      {(pendingJoinCode || joinLinkNotice) && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--role-border)] bg-[var(--role-soft)] px-5 py-3.5 shadow-2xs">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--role-primary)] text-white">
              <Link2 className="h-4 w-4" />
            </span>
            <div>
              <p className="text-sm font-semibold text-[var(--ink-primary)]">
                {t.loop7.joinCodeBannerTitle}
              </p>
              <p className="text-xs text-[var(--ink-secondary)]">{t.loop7.joinCodeBannerDesc}</p>
              {joinLinkNotice && (
                <p className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-[var(--tone-success-ink)]">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {joinLinkNotice}
                </p>
              )}
              {joinLinkError && (
                <p className="mt-1 text-xs font-medium text-[var(--tone-danger-ink)]">{joinLinkError}</p>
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
                  className="w-36 rounded-xl border border-[var(--role-border)] bg-[var(--surface-input)] px-3 py-1.5 font-mono text-xs font-bold text-[var(--ink-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                />
                <button
                  type="button"
                  disabled={joiningByLink || !joinCodeInput.trim()}
                  onClick={() => void handleJoinByLinkCode()}
                  className="rounded-xl bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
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
              className="rounded-lg p-1 text-[var(--role-soft-ink)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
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
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--role-soft-ink)]">
              <span
                className="h-2 w-2 rounded-full bg-[var(--role-primary)] motion-safe:animate-pulse"
                aria-hidden="true"
              />
              {locale === "en" ? "Focus Mode" : "专注模式"}
            </span>
            <h1 className="truncate text-sm font-bold tracking-tight text-[var(--ink-primary)]">
              {currentFocusTitle}
            </h1>
          </div>
          <div className="flex items-center gap-2.5">
            <span className="hidden text-[11px] text-[var(--ink-muted)] sm:inline">
              {locale === "en" ? "Press Esc to exit" : "按 Esc 快速退出"}
            </span>
            <button
              type="button"
              data-testid="student-focus-exit-btn"
              onClick={() => setFocusMode(false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-semibold text-[var(--ink-primary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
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
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold tabular-nums ${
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
                  <span className="ml-0.5 text-[10px] font-bold">
                    · {locale === "en" ? "Lit today" : "今日已点亮"}
                  </span>
                )}
              </span>
              <span
                data-testid="student-xp-badge"
                className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-3 py-1 text-xs font-semibold text-[var(--tone-info-ink)] tabular-nums"
              >
                <Zap className="h-3.5 w-3.5" />
                {t.student.v3XpLabel.replace(
                  "{xp}",
                  motivational.xpPoints.toLocaleString(),
                )}
              </span>
              {motivational.streakProtected && (
                <span
                  data-testid="student-streak-protection-hint"
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--tone-info-ink)]"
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
                      className={`flex h-6 w-6 items-center justify-center rounded-full border text-[10px] font-bold transition ${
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
                    <span className="text-[10px] leading-none text-[var(--ink-muted)]">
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
                          className="text-[11px] font-semibold text-[var(--role-soft-ink)] hover:underline"
                        >
                          {locale === "en" ? "Review mistakes" : "复习错题"}
                        </button>
                        <span className="text-[10px] text-[var(--ink-muted)]">·</span>
                        <button
                          type="button"
                          onClick={() => onChangeTab("textbooks")}
                          className="text-[11px] font-semibold text-[var(--role-soft-ink)] hover:underline"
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
                        className="inline-flex items-center gap-0.5 rounded-full bg-[var(--tone-success-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-success-ink)]"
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
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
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
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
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
            initialSubjectCode={targetTextbookSelection?.subjectCode}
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
            />
          </ContentFadeIn>
        </Suspense>
      )}

      {activeTab === "mistakes" && (
        <Suspense fallback={<CardListSkeleton count={3} />}>
          <ContentFadeIn>
            <MistakeNotebookPanel
              assignments={assignments}
              aiSettings={aiSettings}
              initialViewMode={targetMistakeViewMode}
              onConsumeInitialViewMode={() => setTargetMistakeViewMode(undefined)}
              onRefresh={handleRefreshAll}
              onStartTutor={handleStartTutor}
              focusMode={focusMode}
              onSetFocusMode={setFocusMode}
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
              onOpenTextbookChapter={({ textbookId, subjectCode }) => {
                setTargetTextbookSelection({ textbookId, subjectCode });
                onChangeTab?.("textbooks");
              }}
              onStartTutor={handleStartTutor}
            />
          </ContentFadeIn>
        </Suspense>
      )}
      </div>
      </ErrorBoundary>

      {/* Floating Quick-Exit Button when Focus Mode is active */}
      {focusMode && (
        <button
          type="button"
          data-testid="student-focus-floating-exit"
          onClick={() => setFocusMode(false)}
          className="print-hidden fixed right-5 bottom-5 z-40 inline-flex items-center gap-1.5 rounded-full border border-[var(--role-border)] bg-[var(--surface-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--role-soft-ink)] shadow-lg transition hover:bg-[var(--role-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          aria-label={locale === "en" ? "Exit Focus Mode" : "退出专注模式"}
        >
          <Minimize2 className="h-3.5 w-3.5" />
          <span>{locale === "en" ? "Exit Focus" : "退出专注模式"}</span>
          <kbd className="hidden rounded border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)] sm:inline">
            Esc
          </kbd>
        </button>
      )}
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
