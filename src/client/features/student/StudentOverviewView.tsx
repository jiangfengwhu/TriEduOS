import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Bell,
  BookMarked,
  CalendarDays,
  CheckCircle2,
  Focus,
  Heart,
  Loader2,
  NotebookPen,
  Plus,
  Sparkles,
  Target,
  Wrench,
} from "lucide-react";
import { acknowledgeAnnouncement } from "@/api";
import type {
  AssignmentItem,
  StudentAssignmentDetail,
  StudentEncouragementsResponse,
  StudentHubResponse,
  WorkspaceDashboardResponse,
} from "@shared/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Paper } from "@/components/ui/paper";
import { Progress } from "@/components/ui/progress";
import { Seal } from "@/components/ui/seal";
import { Separator } from "@/components/ui/separator";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import { Tally } from "@/components/ui/tally";
import { toast } from "@/components/ui/sonner";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import { prefersReducedMotion } from "@/lib/scroll-behavior";
import { useI18n } from "@/i18n/context";
import type { Locale } from "@shared/types";
import {
  ENCOURAGEMENT_HIGHLIGHT_DURATION_MS,
  evaluateTimetableSchedule,
  masteryBandLabel,
  resolveEncouragementFocusTarget,
  selectTodayTimetableWindow,
  useMinuteClock,
  type EncouragementFocusResolution,
  type StudentNotificationFocus,
  type StudentScheduleSection,
  type StudentTabId,
  type TutorLaunchContext,
} from "./shared";

export {
  ENCOURAGEMENT_HIGHLIGHT_DURATION_MS,
  resolveEncouragementFocusTarget,
  type EncouragementFocusResolution,
  type StudentNotificationFocus,
};

export type OverviewPendingAssignment = Pick<AssignmentItem, "id" | "titleZh"> & {
  subject?: string;
  submissionStatus?: StudentAssignmentDetail["submissionStatus"];
  returnReason?: string | null;
};

export interface OverviewStampLabels {
  study: string;
  focus: string;
  today: string;
  flowerText: (count: number) => string;
  overrideCancelled: string;
  overrideShifted: string;
}

/** 按当前语言环境返回学习书桌印章与课表调代课徽章文案 */
export function getOverviewStampLabels(locale: Locale): OverviewStampLabels {
  if (locale === "en") {
    return {
      study: "STUDY",
      focus: "FOCUS",
      today: "TODAY",
      flowerText: (count: number) => `${count}★`,
      overrideCancelled: "Cancelled",
      overrideShifted: "Shifted",
    };
  }
  return {
    study: "自习",
    focus: "专注",
    today: "今日",
    flowerText: (count: number) => `${count}朵`,
    overrideCancelled: "已停课",
    overrideShifted: "已调代课",
  };
}

export interface OverviewPendingSummary {
  totalCount: number;
  regularCount: number;
  returnedCount: number;
  returnedNote: string | null;
}

/** 统一学习书桌「待交活页作业」与「活页作业 → 待完成」计数口径（含打回待订正） */
export function formatOverviewPendingAssignmentsSummary(
  regularCount: number,
  returnedCount: number,
): OverviewPendingSummary {
  const safeRegular = Math.max(0, regularCount);
  const safeReturned = Math.max(0, returnedCount);
  const totalCount = safeRegular + safeReturned;
  return {
    totalCount,
    regularCount: safeRegular,
    returnedCount: safeReturned,
    returnedNote: safeReturned > 0 ? `含 ${safeReturned} 份待订正` : null,
  };
}

/** 过滤待处理作业并将教师打回待订正（returned）固定排在普通待交（pending）之前 */
export function sortPendingAssignments<T extends OverviewPendingAssignment>(
  assignments: T[],
): T[] {
  const returned: T[] = [];
  const pending: T[] = [];
  for (const item of assignments) {
    if (item.submissionStatus === "returned") {
      returned.push(item);
    } else if (!item.submissionStatus || item.submissionStatus === "pending") {
      pending.push(item);
    }
  }
  return [...returned, ...pending];
}

export const DAILY_GOAL_CELEBRATION_STORAGE_PREFIX = "trieduos:daily-goal-celebrated";
const memoryCelebratedGoalKeys = new Set<string>();

/** 格式化本地自然日键（YYYY-MM-DD） */
export function formatLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 生成按自然日 + 用户维度隔离的每日自习目标达标庆祝去重键 */
export function getDailyGoalCelebrationStorageKey(
  dateKeyOrDate: string | Date = new Date(),
  userId?: string | null,
): string {
  const dateKey = typeof dateKeyOrDate === "string" ? dateKeyOrDate : formatLocalDateKey(dateKeyOrDate);
  const userScope = userId?.trim() || "anonymous";
  return `${DAILY_GOAL_CELEBRATION_STORAGE_PREFIX}:${dateKey}:${userScope}`;
}

/**
 * 尝试认领当日达标庆祝资格：同一自然日 + 同一用户仅首次返回 true，后续刷新/切页返回 false。
 */
export function claimDailyGoalCelebration(
  dateKeyOrDate: string | Date = new Date(),
  userId?: string | null,
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
): boolean {
  const key = getDailyGoalCelebrationStorageKey(dateKeyOrDate, userId);
  const resolvedStorage =
    storage !== undefined
      ? storage
      : typeof window !== "undefined"
        ? window.localStorage
        : null;

  if (resolvedStorage) {
    try {
      if (resolvedStorage.getItem(key) === "1") {
        return false;
      }
      resolvedStorage.setItem(key, "1");
      return true;
    } catch {
      // 隐私模式或存储受限时降级为会话内内存去重
    }
  }

  if (memoryCelebratedGoalKeys.has(key)) {
    return false;
  }
  memoryCelebratedGoalKeys.add(key);
  return true;
}

export interface StudentOverviewViewProps {
  workspace: WorkspaceDashboardResponse | null;
  hub: StudentHubResponse | null;
  encouragements: StudentEncouragementsResponse | null;
  focusMode?: boolean;
  isExamLocked?: boolean;
  onEnterFocusMode?: () => void;
  onOpenJoinClass?: () => void;
  onOpenWorkflows?: () => void;
  onOpenSubjectTools?: () => void;
  onNavigateTab: (tab: StudentTabId) => void;
  onNavigateScheduleSection?: (section: StudentScheduleSection) => void;
  onOpenAssignment: (assignmentId: string) => void;
  onOpenMistakeReview: () => void;
  onOpenKnowledgeMastery?: () => void;
  onLaunchTutor: (ctx?: TutorLaunchContext) => void;
  onRefreshHub?: () => void;
}

export function StudentOverviewView({
  workspace,
  hub,
  encouragements,
  focusMode = false,
  isExamLocked = false,
  onEnterFocusMode,
  onOpenJoinClass,
  onOpenWorkflows,
  onOpenSubjectTools,
  onNavigateTab,
  onNavigateScheduleSection,
  onOpenAssignment,
  onOpenMistakeReview,
  onOpenKnowledgeMastery,
  onLaunchTutor,
  onRefreshHub,
}: StudentOverviewViewProps) {
  const { locale } = useI18n();
  const stampLabels = useMemo(() => getOverviewStampLabels(locale), [locale]);
  const { guardWrite } = useRoleSandboxWriteGuard("学生");
  const [autoFocusOnNoteOpen, setAutoFocusOnNoteOpen] = useState(true);
  const [showMondayPreview, setShowMondayPreview] = useState(false);
  const [ackedAnnouncementIds, setAckedAnnouncementIds] = useState<Record<string, boolean>>({});
  const [ackingAnnouncementId, setAckingAnnouncementId] = useState<string | null>(null);
  const now = useMinuteClock();

  const studentName = workspace?.currentUser.displayName ?? "同学";
  const schoolName = workspace?.school.name ?? "三元示范学校";
  const className =
    hub?.enrolledClasses?.[0]?.className ?? workspace?.currentUser.className ?? "我的学习班级";

  const hubAssignments = useMemo(() => hub?.assignments ?? [], [hub?.assignments]);
  const fallbackAssignments = useMemo(() => workspace?.assignments ?? [], [workspace?.assignments]);

  const pendingAssignments = useMemo<OverviewPendingAssignment[]>(() => {
    if (hubAssignments.length > 0) {
      return sortPendingAssignments(hubAssignments);
    }
    return sortPendingAssignments(fallbackAssignments);
  }, [fallbackAssignments, hubAssignments]);

  const returnedAssignments = useMemo(
    () => pendingAssignments.filter((a) => a.submissionStatus === "returned"),
    [pendingAssignments],
  );
  const regularPendingAssignments = useMemo(
    () => pendingAssignments.filter((a) => a.submissionStatus !== "returned"),
    [pendingAssignments],
  );
  const topReturnedAssignment = returnedAssignments[0] ?? null;
  const pendingSummary = useMemo(
    () =>
      formatOverviewPendingAssignmentsSummary(
        regularPendingAssignments.length,
        returnedAssignments.length,
      ),
    [regularPendingAssignments.length, returnedAssignments.length],
  );

  const dueMistakesCount =
    hub?.mistakesSummary?.dueCount ??
    hub?.dailyActivity?.dailyGoal?.dueMistakesToday ??
    hub?.mistakesSummary?.unmastered ??
    0;

  const weakKnowledgeNodes = useMemo(() => {
    const nodes = hub?.knowledgeMastery?.nodes ?? [];
    return [...nodes]
      .sort((a, b) => a.pKnow - b.pKnow)
      .slice(0, 3);
  }, [hub?.knowledgeMastery?.nodes]);

  const schedule = useMemo(
    () => evaluateTimetableSchedule(hub?.timetable ?? [], now),
    [hub?.timetable, now],
  );
  const visibleTodaySlots = useMemo(
    () => selectTodayTimetableWindow(schedule, 4),
    [schedule],
  );

  const maybeEnterFocusMode = () => {
    if (autoFocusOnNoteOpen && !focusMode) {
      onEnterFocusMode?.();
    }
  };

  const allAnnouncements = useMemo(
    () => (hub?.announcements?.length ? hub.announcements : workspace?.announcements ?? []),
    [hub?.announcements, workspace?.announcements],
  );
  const unreadAnnouncements = useMemo(
    () => allAnnouncements.filter((a) => !a.acknowledgedByMe && !ackedAnnouncementIds[a.id]),
    [ackedAnnouncementIds, allAnnouncements],
  );
  const unreadAnnouncementsCount = unreadAnnouncements.length;
  const latestUnreadAnnouncement = unreadAnnouncements[0] ?? null;
  const latestAnnouncement = latestUnreadAnnouncement ?? allAnnouncements[0] ?? null;
  const canInlineAckLatest = Boolean(latestUnreadAnnouncement && !latestUnreadAnnouncement.form);

  const handleInlineAckAnnouncement = async () => {
    if (!latestUnreadAnnouncement || latestUnreadAnnouncement.form || ackingAnnouncementId) return;
    if (!guardWrite("确认公告已读回执")) return;
    const targetId = latestUnreadAnnouncement.id;
    setAckingAnnouncementId(targetId);
    try {
      await acknowledgeAnnouncement(targetId);
      setAckedAnnouncementIds((prev) => ({ ...prev, [targetId]: true }));
      toast.success("已提交公告已读回执");
      onRefreshHub?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交回执失败");
    } finally {
      setAckingAnnouncementId(null);
    }
  };

  const totalHighlightsCount = encouragements?.highlights?.length ?? 0;
  const totalEncouragementsCount =
    encouragements?.totalEncouragementCount ?? encouragements?.recentEncouragements?.length ?? 0;
  const weeklyPraiseCount = encouragements?.weeklyPraiseCount ?? 0;

  const dailyGoal = hub?.dailyActivity?.dailyGoal;
  const dailyGoalPercent =
    dailyGoal && dailyGoal.total > 0
      ? Math.min(100, Math.round((dailyGoal.completed / dailyGoal.total) * 100))
      : 0;
  const isDailyGoalAchieved = Boolean(dailyGoal && dailyGoal.total > 0 && dailyGoalPercent === 100);
  const todayDateKey = formatLocalDateKey(now);
  const currentUserId = workspace?.currentUser?.id ?? null;
  const [isCelebratingGoal, setIsCelebratingGoal] = useState(false);

  useEffect(() => {
    if (!isDailyGoalAchieved) {
      setIsCelebratingGoal(false);
      return;
    }
    const claimed = claimDailyGoalCelebration(todayDateKey, currentUserId);
    if (!claimed) return;

    toast.success("今日自习小目标已 100% 达成，继续保持好节奏");
    if (!prefersReducedMotion()) {
      setIsCelebratingGoal(true);
      const timer = window.setTimeout(() => {
        setIsCelebratingGoal(false);
      }, 1400);
      return () => window.clearTimeout(timer);
    }
  }, [currentUserId, isDailyGoalAchieved, todayDateKey]);

  const streakDays = hub?.dailyActivity?.streakDays;

  return (
    <div className="flex flex-col gap-6" data-student-view="overview">
      {/* 1. 顶部素纸活页欢迎纸眉 */}
      <Paper
        stock="paper"
        rules="none"
        fastener="clip"
        fastenerClassName="right-3 sm:right-4"
        seed="student-overview-header"
        className="p-6 sm:p-7"
      >
        <div className="flex flex-wrap items-start justify-between gap-4 pr-10 sm:pr-12">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              <span>{schoolName}</span>
              <span>·</span>
              <span>{className}</span>
              {onOpenJoinClass ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disableInk
                  data-testid="student-overview-join-class-btn"
                  className="h-6 gap-1 px-2 text-xs text-ink-you hover:bg-paper-shade"
                  onClick={onOpenJoinClass}
                >
                  <Plus className="size-3" />
                  <span>加入班级</span>
                </Button>
              ) : null}
              {onOpenWorkflows ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disableInk
                  data-testid="student-overview-workflows-btn"
                  className="h-6 gap-1 px-2 text-xs text-ink-you hover:bg-paper-shade"
                  onClick={onOpenWorkflows}
                >
                  <Bell className="size-3" />
                  <span>定时学习提醒</span>
                </Button>
              ) : null}
              {onOpenSubjectTools && !isExamLocked ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disableInk
                  data-testid="student-overview-subject-tools-btn"
                  className="h-6 gap-1 px-2 text-xs text-ink-you hover:bg-paper-shade"
                  onClick={onOpenSubjectTools}
                >
                  <Wrench className="size-3" />
                  <span>学科教具实验室</span>
                </Button>
              ) : null}
              {typeof streakDays === "number" ? (
                streakDays > 0 ? (
                  <Badge
                    variant="secondary"
                    disableInk
                    data-testid="student-streak-badge"
                    className="ll-num tabular-nums"
                  >
                    连续自习 {streakDays} 天
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    disableInk
                    data-testid="student-streak-start-badge"
                    className="border-emerald-700/35 bg-emerald-50 text-emerald-900 dark:border-green/50 dark:bg-emerald-950/80 dark:text-emerald-200"
                  >
                    今日开启连续自习
                  </Badge>
                )
              ) : null}
            </div>
            <h2 className="font-hand text-2xl font-bold text-ink sm:text-3xl">
              {studentName}，翻开今天的活页本吧
            </h2>
            <p className="max-w-2xl text-sm leading-relaxed text-ink-soft">
              先清点今天的待办便签，再专心完成一份活页作业或翻转几道错题卡片，学习节奏由你掌握。
            </p>
          </div>

          <div className="flex items-center gap-3">
            <div
              data-testid="student-study-seal-wrap"
              data-goal-achieved={isDailyGoalAchieved ? "true" : "false"}
              data-celebrating={isCelebratingGoal ? "true" : "false"}
              className={`rounded-full transition-shadow duration-300 ${
                isDailyGoalAchieved
                  ? "ring-2 ring-emerald-700/35 ring-offset-2 ring-offset-paper dark:ring-green/45"
                  : ""
              } ${isCelebratingGoal ? "student-goal-celebrate-pulse" : ""}`}
            >
              <Seal
                variant="scallop"
                text={stampLabels.study}
                tone="marker"
                size={58}
                seed="student-desk-seal"
              />
            </div>
            <Stamp
              text={stampLabels.focus}
              shape="round"
              ink="ink-you"
              size={60}
              tilt={-5}
              seed="student-focus-stamp"
            />
          </div>
        </div>

        {dailyGoal ? (
          <>
            <Separator disableInk className="my-5" />
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-4">
              <div className="w-full min-w-0 space-y-1.5 sm:min-w-[220px] sm:flex-1">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-ink-muted">
                  <span className="whitespace-nowrap font-bold text-ink">今日自习小目标</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`ll-num whitespace-nowrap tabular-nums ${
                        isDailyGoalAchieved ? "font-semibold text-emerald-800 dark:text-emerald-200" : ""
                      }`}
                    >
                      已完成 {dailyGoal.completed} / {dailyGoal.total} 项（{dailyGoalPercent}%）
                    </span>
                    {isDailyGoalAchieved ? (
                      <Badge
                        variant="outline"
                        disableInk
                        data-testid="student-daily-goal-achieved-badge"
                        className={`border-emerald-700/40 bg-emerald-50 px-2 py-0 text-xs font-semibold text-emerald-900 dark:border-green/50 dark:bg-emerald-950/80 dark:text-emerald-200 ${
                          isCelebratingGoal ? "student-goal-celebrate-pulse" : ""
                        }`}
                      >
                        今日已达成
                      </Badge>
                    ) : null}
                  </div>
                </div>
                <Progress value={dailyGoalPercent} disableInk />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                <span>今日正字打卡</span>
                <Tally
                  count={dailyGoal.completed}
                  size="sm"
                  tone="blue"
                  seed="student-daily-tally"
                  data-testid="student-daily-tally"
                  className={dailyGoal.completed === 0 ? "sr-only" : undefined}
                />
                {dailyGoal.completed === 0 ? (
                  <>
                    <span
                      data-testid="student-daily-tally-zero"
                      aria-hidden="true"
                      className="inline-flex size-6 items-center justify-center rounded border border-dashed border-ink-muted/50 bg-paper-shade/40 font-mono text-xs tabular-nums text-ink-muted"
                    >
                      0
                    </span>
                    <span>今日 0 笔 · 完成首项点亮</span>
                  </>
                ) : (
                  <span className="ll-num tabular-nums">今日已点亮 {dailyGoal.completed} 笔</span>
                )}
              </div>
            </div>
          </>
        ) : null}
      </Paper>

      {/* 1.5 打回待订正置顶提醒横幅 */}
      {topReturnedAssignment ? (
        <Paper
          stock="slip"
          seed="student-returned-homework-alert"
          data-testid="overview-returned-homework-banner"
          className="flex flex-wrap items-center justify-between gap-3 border-red/45 bg-red/5 px-4 py-3"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <Badge variant="destructive" disableInk className="shrink-0 gap-1">
              <AlertCircle className="size-3" />
              <span>打回待订正</span>
            </Badge>
            <p className="min-w-0 truncate text-sm font-bold text-ink">
              {topReturnedAssignment.subject ? `${topReturnedAssignment.subject} · ` : ""}
              {topReturnedAssignment.titleZh}
              <span className="font-normal text-ink-muted">
                {returnedAssignments.length > 1
                  ? `（共 ${returnedAssignments.length} 份作业被老师批注退回，请优先订正）`
                  : "（老师已批注退回，请优先订正）"}
              </span>
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="overview-returned-banner-cta"
            className="shrink-0 border-red/50 bg-paper text-red hover:bg-red/10"
            onClick={() => {
              maybeEnterFocusMode();
              onOpenAssignment(topReturnedAssignment.id);
            }}
          >
            <span>立即订正</span>
            <ArrowRight className="size-3.5" />
          </Button>
        </Paper>
      ) : null}

      {/* 2. 今日待办便签软木板 */}
      <Paper stock="kraft" seed="student-todo-corkboard" className="p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-hand text-xl font-bold text-ink">今日待办便签板</h2>
            <p className="text-xs text-ink-muted">
              三件事按轻重缓急贴好，点开便签即可进入沉浸专注模式
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="overview-auto-focus-toggle"
              aria-pressed={autoFocusOnNoteOpen}
              className={
                autoFocusOnNoteOpen
                  ? "border-green/50 bg-paper/90 text-green hover:bg-paper"
                  : "bg-paper/70 text-ink-muted hover:bg-paper"
              }
              onClick={() => setAutoFocusOnNoteOpen((prev) => !prev)}
            >
              <Focus className="size-3.5" />
              <span>{autoFocusOnNoteOpen ? "点开便签自动专注：开" : "点开便签自动专注：关"}</span>
            </Button>
            <Stamp
              text={stampLabels.today}
              shape="rect"
              ink="ink"
              w={74}
              h={28}
              tilt={-2}
              seed="student-today-stamp"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <StickyNote color="yellow" seed="student-note-review" tilt className="w-full max-w-none">
            <StickyNoteTitle className="flex items-center gap-1.5 text-base font-bold">
              <BookMarked className="size-4 text-marker" />
              <span>今日到期记忆复习</span>
            </StickyNoteTitle>
            <StickyNoteContent className="space-y-2 text-sm leading-relaxed">
              {dueMistakesCount > 0 ? (
                <p>
                  今日共有{" "}
                  <strong className="ll-num font-hand text-lg tabular-nums text-ink">
                    {dueMistakesCount}
                  </strong>{" "}
                  道错题进入最佳巩固窗口，建议花 5 分钟完成翻卡自测。
                </p>
              ) : (
                <p data-testid="overview-due-mistakes-zero">
                  今日到期错题 <strong className="ll-num font-hand text-lg tabular-nums text-ink">0</strong>{" "}
                  道，记忆保持得很稳！可以随时去错题本整理或抽查旧题。
                </p>
              )}
            </StickyNoteContent>
            <StickyNoteFooter className="pt-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="overview-note-review-btn"
                onClick={() => {
                  maybeEnterFocusMode();
                  onOpenMistakeReview();
                }}
              >
                <span>{dueMistakesCount > 0 ? "开始翻卡复习" : "浏览错题本"}</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </StickyNoteFooter>
          </StickyNote>

          <StickyNote color="blue" seed="student-note-assignments" tilt className="w-full max-w-none">
            <StickyNoteTitle className="flex flex-wrap items-center justify-between gap-1.5 text-base font-bold">
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <NotebookPen className="size-4 shrink-0 text-ink-you" />
                <span>待交活页作业</span>
              </span>
            </StickyNoteTitle>
            <StickyNoteContent className="space-y-2 text-sm leading-relaxed">
              {regularPendingAssignments.length > 0 ? (
                <>
                  <p data-testid="overview-pending-assignments-summary">
                    当前有{" "}
                    <strong className="ll-num font-hand text-lg tabular-nums text-ink">
                      {pendingSummary.totalCount}
                    </strong>{" "}
                    份待完成作业
                    {pendingSummary.returnedNote ? (
                      <span className="text-ink-muted">（{pendingSummary.returnedNote}）</span>
                    ) : null}
                    ，最近一份：
                  </p>
                  <p className="line-clamp-2 font-bold text-ink">
                    {regularPendingAssignments[0]?.titleZh}
                  </p>
                </>
              ) : topReturnedAssignment ? (
                <p data-testid="overview-regular-pending-cleared" className="text-ink-soft">
                  当前共有{" "}
                  <strong className="ll-num font-hand text-base tabular-nums text-ink">
                    {pendingSummary.totalCount}
                  </strong>{" "}
                  份待订正作业；普通待交作业已清零，完成上方退回订正即可全部完成
                </p>
              ) : (
                <p data-testid="overview-pending-assignments-zero">
                  当前待交作业 <strong className="ll-num font-hand text-lg tabular-nums text-ink">0</strong>{" "}
                  份，已全部提交，真棒！可以去错题本或教材阅读台自由探索。
                </p>
              )}
            </StickyNoteContent>
            <StickyNoteFooter className="pt-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="overview-note-assignments-btn"
                onClick={() => {
                  maybeEnterFocusMode();
                  const firstRegular = regularPendingAssignments[0];
                  if (firstRegular) {
                    onOpenAssignment(firstRegular.id);
                  } else {
                    onNavigateTab("assignments");
                  }
                }}
              >
                <span>{regularPendingAssignments.length > 0 ? "去写作业" : "查看作业本"}</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </StickyNoteFooter>
          </StickyNote>

          <StickyNote color="green" seed="student-note-tutor" tilt className="w-full max-w-none">
            <StickyNoteTitle className="flex items-center gap-1.5 text-base font-bold">
              <Sparkles className="size-4 text-green" />
              <span>苏格拉底启发式助教</span>
            </StickyNoteTitle>
            <StickyNoteContent className="space-y-2 text-sm leading-relaxed">
              <p>
                遇到卡壳的题目先别直接抄答案，把你的草稿思路告诉助教，一步步拆解更容易记住。
              </p>
            </StickyNoteContent>
            <StickyNoteFooter className="pt-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isExamLocked}
                data-testid="overview-note-tutor-btn"
                onClick={() => {
                  maybeEnterFocusMode();
                  onLaunchTutor({
                    sourceTab: "overview",
                    sourceLabel: "学习书桌",
                  });
                }}
              >
                <span>进入导学空间</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </StickyNoteFooter>
          </StickyNote>
        </div>
      </Paper>

      {/* 3. 薄弱知识点精简提示 */}
      <section className="space-y-3" aria-label="重点巩固知识点">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Target className="size-4 text-marker" />
            <h2 className="font-hand text-xl font-bold text-ink">重点巩固知识点 Top 3</h2>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disableInk
            data-testid="overview-open-knowledge-mastery-btn"
            onClick={() => {
              if (onOpenKnowledgeMastery) {
                onOpenKnowledgeMastery();
              } else {
                onNavigateTab("mistakes");
              }
            }}
          >
            <span>查看完整知识掌握</span>
            <ArrowRight className="size-3.5" />
          </Button>
        </div>

        {weakKnowledgeNodes.length === 0 ? (
          <Paper stock="index-card" rules="none" seed="student-weak-empty" className="p-5">
            <Empty>
              <EmptyMedia pose="wave" size={84} seed="student-weak-empty-mascot" />
              <EmptyHeader>
                <EmptyTitle>还没有生成薄弱点记录</EmptyTitle>
                <EmptyDescription>
                  完成作业或收录错题后，系统会自动为你梳理最值得优先巩固的 3 个知识点。
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </Paper>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {weakKnowledgeNodes.map((node, index) => {
              const percent = Math.round(Math.max(0, Math.min(1, node.pKnow)) * 100);
              return (
                <IndexCard key={node.nodeId} rules="none" seed={`weak-node-${node.nodeId}`} hole>
                  <IndexCardHeader className="h-auto min-h-[49px] flex-row items-start justify-between gap-2 pt-2 pb-2.5">
                    <div className="min-w-0 space-y-1">
                      <Badge variant="outline" disableInk>{node.subjectZh}</Badge>
                      <IndexCardTitle className="font-hand text-base leading-snug font-bold text-ink">
                        {index + 1}. {node.nameZh}
                      </IndexCardTitle>
                    </div>
                    <Badge variant={node.masteryBand === "weak" ? "destructive" : "secondary"} disableInk>
                      {masteryBandLabel(node.masteryBand)}
                    </Badge>
                  </IndexCardHeader>
                  <IndexCardContent className="space-y-2.5 pt-2">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs text-ink-muted">
                        <span>当前掌握进度</span>
                        <span className="ll-num font-bold tabular-nums text-ink">{percent}%</span>
                      </div>
                      <Progress value={percent} disableInk />
                    </div>
                  </IndexCardContent>
                  <IndexCardFooter className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disableInk
                      disabled={isExamLocked}
                      onClick={() =>
                        onLaunchTutor({
                          subject: node.subjectZh,
                          knowledgePoint: node.nameZh,
                          sourceTab: "overview",
                          sourceLabel: `薄弱点 · ${node.nameZh}`,
                          prompt: `请用启发式提问帮我彻底弄懂「${node.nameZh}」这个知识点。`,
                        })
                      }
                    >
                      启发讲解
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disableInk
                      onClick={() => {
                        if (onOpenKnowledgeMastery) {
                          onOpenKnowledgeMastery();
                        } else {
                          onNavigateTab("mistakes");
                        }
                      }}
                    >
                      看学情
                    </Button>
                  </IndexCardFooter>
                </IndexCard>
              );
            })}
          </div>
        )}
      </section>

      {/* 4. 今日课表摘要 + 未读公告/鼓励摘要入口卡片（完整回执与鼓励墙归口「课表与公告」） */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <Paper
            stock="paper"
            rules="none"
            seed="student-today-schedule"
            data-testid="overview-today-schedule-card"
            className="h-full p-5"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <CalendarDays className="size-4 text-green" />
                <h2 className="font-hand text-lg font-bold text-ink">
                  今日课表摘要（{schedule.todayLabel}）
                </h2>
                {schedule.todaySlots.length > visibleTodaySlots.length ? (
                  <Badge
                    variant="outline"
                    disableInk
                    data-testid="overview-today-schedule-window-count"
                    className="ll-num tabular-nums text-xs text-ink-muted"
                  >
                    显示 {visibleTodaySlots.length} / {schedule.todaySlots.length} 节
                  </Badge>
                ) : null}
                {schedule.ongoingSlot ? (
                  <Badge variant="secondary" disableInk className="border-green/40 bg-green/15 text-green">
                    正在上课：{schedule.ongoingSlot.subject}
                  </Badge>
                ) : schedule.nextSlot ? (
                  <Badge variant="outline" disableInk>
                    下一节：{schedule.nextSlot.subject}
                  </Badge>
                ) : null}
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disableInk
                onClick={() => onNavigateTab("schedule")}
              >
                <span>完整周课表</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </div>

            {schedule.todaySlots.length === 0 ? (
              <div className="space-y-3" data-testid="overview-schedule-empty-state">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-dashed border-line-soft bg-paper/75 px-4 py-3">
                  <div className="space-y-0.5">
                    <p className="text-sm font-bold text-ink">
                      {schedule.isWeekend
                        ? `今日周末无排课（${schedule.todayLabel}）`
                        : "今日暂无排课"}
                    </p>
                    <p className="text-xs text-ink-muted">
                      {schedule.isWeekend
                        ? "好好放松或安排一段轻量的错题翻卡复习吧。"
                        : "适合自主复习和整理笔记。"}
                    </p>
                  </div>
                  {schedule.mondayPreviewSlots.length > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="overview-preview-monday-btn"
                      onClick={() => setShowMondayPreview((prev) => !prev)}
                    >
                      {showMondayPreview ? "收起周一课表预览" : "预览周一课表"}
                    </Button>
                  ) : null}
                </div>

                {showMondayPreview && schedule.mondayPreviewSlots.length > 0 ? (
                  <div className="space-y-2" data-testid="overview-monday-preview-list">
                    <p className="text-xs font-medium text-ink-muted">
                      周一课表预览（非今日，仅供提前准备书本）：
                    </p>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {schedule.mondayPreviewSlots.slice(0, 4).map((slot) => (
                        <Paper
                          key={slot.id}
                          stock="slip"
                          seed={`monday-preview-slot-${slot.id}`}
                          className="flex items-center justify-between gap-2 p-3 opacity-90"
                        >
                          <div className="min-w-0">
                            <p
                              className="truncate font-hand text-base font-bold text-ink"
                              title={`${slot.periodLabel} · ${slot.subject}`}
                            >
                              {slot.periodLabel} · {slot.subject}
                            </p>
                            <p
                              className="truncate text-xs text-ink-muted"
                              title={`周一 ${slot.startTime}-${slot.endTime} · ${slot.room || "本班教室"}`}
                            >
                              周一 {slot.startTime}-{slot.endTime} · {slot.room || "本班教室"}
                            </p>
                          </div>
                          <Badge variant="outline" disableInk className="shrink-0 text-xs">
                            周一预览
                          </Badge>
                        </Paper>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {visibleTodaySlots.map((slot) => {
                  const meta = schedule.slotStatusMap.get(slot.id);
                  const isOngoing = meta?.phase === "ongoing";
                  const isNext = meta?.phase === "next";
                  const isFinished = meta?.phase === "finished";
                  return (
                    <Paper
                      key={slot.id}
                      stock="slip"
                      seed={`today-slot-${slot.id}`}
                      data-testid={`overview-today-slot-${slot.id}`}
                      data-slot-status={meta?.phase ?? "upcoming"}
                      className={`flex flex-col gap-1.5 p-3 transition-colors ${
                        isOngoing
                          ? "border-l-4 border-l-green bg-green/10"
                          : isNext
                            ? "border-l-4 border-l-ink-you/60 bg-paper"
                            : isFinished
                              ? "opacity-70"
                              : ""
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p
                            className="truncate font-hand text-base font-bold text-ink"
                            title={`${slot.periodLabel} · ${slot.subject}`}
                          >
                            {slot.periodLabel} · {slot.subject}
                          </p>
                          <p
                            className="truncate text-xs text-ink-muted"
                            title={`${slot.startTime}-${slot.endTime} · ${slot.room || "本班教室"}`}
                          >
                            {slot.startTime}-{slot.endTime} · {slot.room || "本班教室"}
                          </p>
                        </div>
                        {slot.overrideType ? (
                          <Badge
                            disableInk
                            variant="outline"
                            size="sm"
                            title={
                              slot.overrideReason?.trim()
                                ? `${slot.overrideType === "cancelled" ? stampLabels.overrideCancelled : stampLabels.overrideShifted} · ${slot.overrideReason.trim()}`
                                : slot.overrideType === "cancelled"
                                  ? stampLabels.overrideCancelled
                                  : stampLabels.overrideShifted
                            }
                            data-testid={`overview-slot-override-badge-${slot.id}`}
                            className={`h-5 w-fit shrink-0 px-1.5 font-sans text-xs font-semibold leading-none ${
                              slot.overrideType === "cancelled"
                                ? "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-700 dark:bg-rose-950/80 dark:text-rose-200"
                                : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/80 dark:text-amber-200"
                            }`}
                          >
                            {slot.overrideType === "cancelled"
                              ? stampLabels.overrideCancelled
                              : stampLabels.overrideShifted}
                          </Badge>
                        ) : isOngoing ? (
                          <Badge
                            variant="secondary"
                            disableInk
                            className="shrink-0 border-green/40 bg-green/20 text-green"
                          >
                            正在上课
                          </Badge>
                        ) : isNext ? (
                          <Badge variant="outline" disableInk className="shrink-0 text-ink-you">
                            下一节
                          </Badge>
                        ) : isFinished ? (
                          <span className="shrink-0 text-xs text-ink-muted">已结束</span>
                        ) : null}
                      </div>
                      {(isOngoing || isNext) && meta?.detail ? (
                        <div className="space-y-1">
                          <p className={`text-xs font-medium ${isOngoing ? "text-green" : "text-ink-muted"}`}>
                            {meta.detail}
                          </p>
                          {isOngoing && typeof meta.progressPercent === "number" ? (
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-green/15">
                              <div
                                className="h-full rounded-full bg-green transition-[width] duration-300"
                                style={{ width: `${meta.progressPercent}%` }}
                              />
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </Paper>
                  );
                })}
              </div>
            )}
          </Paper>
        </div>

        <div className="flex flex-col gap-4 lg:col-span-5">
          {/* 未读公告摘要卡 */}
          <Paper
            stock="paper"
            seed="student-overview-announcements-summary"
            data-testid="overview-announcements-summary-card"
            className="flex flex-col justify-between gap-3 p-5"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Bell className="size-4 text-marker" />
                  <h2 className="font-hand text-lg font-bold text-ink">班级公告摘要</h2>
                </div>
                <p className="text-xs text-ink-muted">
                  {unreadAnnouncementsCount > 0
                    ? `有 ${unreadAnnouncementsCount} 条公告待确认已读回执`
                    : allAnnouncements.length > 0
                      ? `共 ${allAnnouncements.length} 条班级公告，已全部确认`
                      : "近期暂无新公告"}
                </p>
              </div>
              <Badge variant={unreadAnnouncementsCount > 0 ? "destructive" : "outline"} disableInk>
                未读 {unreadAnnouncementsCount}
              </Badge>
            </div>

            {latestAnnouncement ? (
              <p className="line-clamp-2 rounded-sm border border-line-soft bg-paper-shade/40 px-3 py-2 text-xs text-ink-soft">
                最新：{latestAnnouncement.titleZh}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2">
              {canInlineAckLatest ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={ackingAnnouncementId === latestUnreadAnnouncement?.id}
                  data-testid="overview-ack-announcement-btn"
                  onClick={() => void handleInlineAckAnnouncement()}
                >
                  {ackingAnnouncementId === latestUnreadAnnouncement?.id ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="size-3.5" />
                  )}
                  <span>
                    {ackingAnnouncementId === latestUnreadAnnouncement?.id
                      ? "提交中..."
                      : "我已阅读回执"}
                  </span>
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="overview-goto-announcements-btn"
                onClick={() => {
                  if (onNavigateScheduleSection) {
                    onNavigateScheduleSection("announcements");
                  } else {
                    onNavigateTab("schedule");
                  }
                }}
              >
                <span>
                  {latestUnreadAnnouncement?.form
                    ? "前往填写回执"
                    : canInlineAckLatest
                      ? "查看全部公告"
                      : "前往处理回执"}
                </span>
                <ArrowRight className="size-3.5" />
              </Button>
            </div>
          </Paper>

          {/* 课堂鼓励摘要卡 */}
          <Paper
            stock="index-card"
            rules="none"
            seed="student-overview-encouragements-summary"
            data-testid="overview-encouragements-summary-card"
            className="flex flex-col justify-between gap-3 p-5"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Heart className="size-4 text-red" />
                  <h2 className="font-hand text-lg font-bold text-ink">课堂闪光点与鼓励</h2>
                </div>
                <p className="text-xs text-ink-muted">
                  本周表扬 {weeklyPraiseCount} 次 · 闪光点 {totalHighlightsCount} 条 · 家长鼓励{" "}
                  {totalEncouragementsCount} 条
                </p>
              </div>
              <Seal
                variant="wax"
                text={stampLabels.flowerText(encouragements?.totalFlowerCount ?? 0)}
                tone="red"
                size={44}
                seed="overview-flower-seal"
              />
            </div>

            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="overview-goto-encouragements-btn"
                onClick={() => {
                  if (onNavigateScheduleSection) {
                    onNavigateScheduleSection("encouragements");
                  } else {
                    onNavigateTab("schedule");
                  }
                }}
              >
                <span>查看鼓励墙</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </div>
          </Paper>
        </div>
      </div>
    </div>
  );
}
