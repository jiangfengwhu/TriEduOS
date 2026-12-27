import {
  ArrowRight,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Clock,
  Copy,
  Download,
  FileText,
  KeyRound,
  Link2,
  Megaphone,
  Pin,
  Settings2,
  Sparkles,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useState, type SubmitEvent } from "react";
import type {
  DayOfWeek,
  StudentHubResponse,
  WorkspaceDashboardResponse,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import {
  buildStorageDownloadUrl,
  createParentLinkCode,
  joinClassByCode,
} from "../../lib/api";
import { formatBilingualText } from "../../lib/bilingual-display";
import { formatGradeLevel, formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import {
  getWeekDateKeys,
  mergeTimetableSlotsWithOverrides,
} from "../../lib/parent-hub";
import {
  analyzeTodaySchedule,
  computeStudentTaskCounts,
  deriveMasteryPathNodes,
  sortStudentOverviewTasks,
  STUDENT_XP_REWARDS,
  WEEK_DAYS,
} from "../../lib/student-daily-flow";
import { StudentHeroMathVisual } from "../common/EduIllustrations";
import { InlineContextualAgentBar } from "../agent/InlineContextualAgentBar";
import { DividerRule, IndexCard, Paper, Stamp, StickyNote } from "../looseleaf";
import { EmptyState } from "../ui/EmptyState";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";
import type { TutorLaunchContext } from "./SocraticTutorPanel";
import { StudentEncouragementsCard } from "./StudentEncouragementsCard";

interface StudentOverviewPanelProps {
  dashboard: WorkspaceDashboardResponse;
  hub: StudentHubResponse | null;
  loadingHub: boolean;
  onRefresh: () => Promise<void>;
  onOpenTab: (tab: string) => void;
  onOpenDueMistakes?: () => void;
  onOpenAssignment: (assignmentId: string) => void;
  onStartTutor: (opts: TutorLaunchContext) => void;
}

export function StudentOverviewPanel({
  dashboard,
  hub,
  loadingHub,
  onRefresh,
  onOpenTab,
  onOpenDueMistakes,
  onOpenAssignment,
  onStartTutor,
}: StudentOverviewPanelProps) {
  const { locale, t, pick } = useI18n();
  const [inviteCode, setInviteCode] = useState("");
  const [joining, setJoining] = useState(false);
  const [joinNotice, setJoinNotice] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);

  const [generatingLink, setGeneratingLink] = useState(false);
  const [latestLinkCode, setLatestLinkCode] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [adminExpanded, setAdminExpanded] = useState(false);

  const dueMistakeCount = hub?.mistakesSummary?.dueCount ?? 0;

  const dayLabel: Record<DayOfWeek, string> = {
    Mon: t.teacher.ttDaysMon,
    Tue: t.teacher.ttDaysTue,
    Wed: t.teacher.ttDaysWed,
    Thu: t.teacher.ttDaysThu,
    Fri: t.teacher.ttDaysFri,
    Sat: t.teacher.ttDaysSat,
    Sun: t.teacher.ttDaysSun,
  };

  async function handleJoinClass(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!inviteCode.trim()) return;
    setJoining(true);
    setJoinNotice(null);
    setJoinError(null);
    try {
      await joinClassByCode(inviteCode.trim());
      setInviteCode("");
      setJoinNotice(t.student.joinClassSuccess);
      await onRefresh();
    } catch (err) {
      setJoinError(getLocalizedErrorMessage(err, t));
    } finally {
      setJoining(false);
    }
  }

  async function handleGenerateParentLinkCode() {
    setGeneratingLink(true);
    setLinkError(null);
    try {
      const res = await createParentLinkCode();
      setLatestLinkCode(res.linkCode.code);
      await onRefresh();
    } catch (err) {
      setLinkError(getLocalizedErrorMessage(err, t));
    } finally {
      setGeneratingLink(false);
    }
  }

  function handleCopy(code: string) {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(code);
    }
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 1800);
  }

  const activeLinkCodes = dashboard.parentLinkCodes ?? [];
  const displayedLinkCode = latestLinkCode || activeLinkCodes[0]?.code || null;

  const assignments = useMemo(() => hub?.assignments ?? [], [hub]);
  const timetable = useMemo(() => hub?.timetable ?? [], [hub]);
  const materials = hub?.materials ?? [];
  const r2Materials = hub?.r2Materials ?? [];
  const announcements = hub?.announcements ?? dashboard.announcements;
  const enrolledClasses = hub?.enrolledClasses ?? dashboard.classes;

  // Minute-level live clock for today's schedule status & countdown (cleaned up on unmount)
  const [scheduleNow, setScheduleNow] = useState<Date>(() => new Date());
  const [showAllTodaySlots, setShowAllTodaySlots] = useState(false);
  const [showAllMasteryNodes, setShowAllMasteryNodes] = useState(false);
  const [weeklyTimetableExpanded, setWeeklyTimetableExpanded] = useState(false);
  const [classMaterialsExpanded, setClassMaterialsExpanded] = useState(false);

  useEffect(() => {
    const interval = setInterval(() => {
      setScheduleNow(new Date());
    }, 60_000);
    return () => clearInterval(interval);
  }, []);

  // Prioritize returned (needs revision) & pending assignments sorted by dueAt ascending
  const todayTasks = useMemo(() => sortStudentOverviewTasks(assignments, 5), [assignments]);
  const taskCounts = useMemo(() => computeStudentTaskCounts(assignments), [assignments]);
  const masteryPathNodes = useMemo(
    () => deriveMasteryPathNodes(hub, pick, 6),
    [hub, pick],
  );
  const heroAssignment = useMemo(
    () =>
      todayTasks.find(
        (a) => a.submissionStatus === "returned" || a.submissionStatus === "pending",
      ) ?? null,
    [todayTasks],
  );
  const heroSubject = heroAssignment
    ? pick(heroAssignment.courseNameZh, heroAssignment.courseNameEn)
    : dueMistakeCount > 0
      ? undefined
      : masteryPathNodes[0]?.subjectLabel;

  const scheduleAnalysis = useMemo(
    () => analyzeTodaySchedule(timetable, scheduleNow),
    [timetable, scheduleNow],
  );
  const { todayDow, todaySlots, nextUpcomingSlot } = scheduleAnalysis;
  const visibleTodaySlots = showAllTodaySlots ? todaySlots : todaySlots.slice(0, 4);

  const overrideBadgeMeta = (overrideType?: "substitute" | "reschedule" | "cancelled") => {
    if (overrideType === "cancelled") {
      return {
        label: locale === "en" ? "Cancelled" : "停课",
        cls: "bg-rose-100 text-rose-700 border border-rose-200",
      };
    }
    if (overrideType === "substitute") {
      return {
        label: locale === "en" ? "Substitute" : "代课",
        cls: "bg-sky-100 text-sky-800 border border-sky-200",
      };
    }
    if (overrideType === "reschedule") {
      return {
        label: locale === "en" ? "Rescheduled" : "调课",
        cls: "bg-amber-100 text-amber-800 border border-amber-200",
      };
    }
    return null;
  };

  const activeWeekDays = WEEK_DAYS.filter(
    (day) => (day !== "Sat" && day !== "Sun") || timetable.some((s) => s.dayOfWeek === day),
  );

  const showColdStartJoinCard = !loadingHub && enrolledClasses.length === 0;

  return (
    <div className="space-y-5">
      {/* Cold-Start Onboarding Card when student has no enrolled classes */}
      {showColdStartJoinCard && (
        <section className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5 shadow-2xs">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--role-primary)] text-white">
              <KeyRound className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                {t.parent.studentOnboardingTitle}
              </h2>
              <p className="mt-1 text-sm text-[var(--ink-secondary)]">{t.parent.studentOnboardingSubtitle}</p>
              <form onSubmit={handleJoinClass} className="mt-4 flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                  placeholder={t.student.joinClassPlaceholder}
                  className="flex-1 rounded-xl border border-emerald-200 bg-[var(--surface-input)] px-3.5 py-2.5 font-mono text-sm uppercase focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
                <button
                  type="submit"
                  disabled={joining || !inviteCode.trim()}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                >
                  <KeyRound className="h-4 w-4" />
                  <span>{joining ? t.student.joiningClass : t.student.joinClassButton}</span>
                </button>
              </form>
              {joinNotice && (
                <p className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  {joinNotice}
                </p>
              )}
              {joinError && <p className="mt-2.5 text-xs font-medium text-rose-600">{joinError}</p>}
            </div>
          </div>
        </section>
      )}

      {/* Loop 8: FSRS Spaced Repetition Due Review Reminder (slim single-row sticky strip) */}
      {dueMistakeCount > 0 && (
        <StickyNote
          color="yellow"
          data-testid="student-fsrs-due-banner"
          className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5"
        >
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]">
              <Sparkles className="h-4 w-4" />
            </span>
            <p className="text-xs font-semibold text-[var(--ll-ink)] sm:text-sm">
              {locale === "en"
                ? `${dueMistakeCount} mistake(s) due for smart spaced review today`
                : `今日有 ${dueMistakeCount} 道到期错题待智能间隔复习`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => (onOpenDueMistakes ? onOpenDueMistakes() : onOpenTab("mistakes"))}
            className="ll-pressable inline-flex items-center gap-1 rounded-lg bg-[var(--ll-pen)] px-3 py-1.5 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:bg-[var(--ll-pen-hover)]"
          >
            {locale === "en" ? "Start Review" : "立即去复习"}
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </StickyNote>
      )}

      {/* Hero Daily Focus & Unified XP Motivation Card */}
      {!showColdStartJoinCard && (
        <Paper
          variant="plain"
          elevation="paper"
          data-testid="student-overview-hero"
          className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center"
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Stamp tone="blue">
                <Sparkles className="h-3 w-3" />
                {heroAssignment
                  ? locale === "en"
                    ? "Priority Task"
                    : "当前优先任务"
                  : dueMistakeCount > 0
                    ? locale === "en"
                      ? "Due Review"
                      : "到期错题复习"
                    : locale === "en"
                      ? "Daily Momentum"
                      : "今日学习节奏"}
              </Stamp>
              <Stamp tone="amber" data-testid="hero-xp-badge" className="tabular-nums">
                {heroAssignment
                  ? `+${STUDENT_XP_REWARDS.assignment} XP`
                  : dueMistakeCount > 0
                    ? `+${STUDENT_XP_REWARDS.mistakeReview} XP`
                    : locale === "en"
                      ? `Homework +${STUDENT_XP_REWARDS.assignment} XP · Review +${STUDENT_XP_REWARDS.mistakeReview} XP`
                      : `完成作业 +${STUDENT_XP_REWARDS.assignment} XP · 掌握错题 +${STUDENT_XP_REWARDS.mistakeReview} XP`}
              </Stamp>
            </div>
            <h2 className="text-base font-bold text-[var(--ll-ink)] sm:text-lg">
              {heroAssignment
                ? formatBilingualText(locale, heroAssignment.titleZh, heroAssignment.titleEn)
                : dueMistakeCount > 0
                  ? locale === "en"
                    ? `Complete ${dueMistakeCount} due mistake review(s)`
                    : `完成 ${dueMistakeCount} 道到期错题智能复习`
                  : locale === "en"
                    ? "All priority tasks are up to date"
                    : "当前优先待办已清空，可继续巩固知识图谱"}
            </h2>
            <p className="text-xs text-[var(--ll-ink-soft)]">
              {heroAssignment
                ? `${formatBilingualText(locale, heroAssignment.courseNameZh, heroAssignment.courseNameEn)} · ${t.common.dueDate}: ${formatLocalDate(heroAssignment.dueAt, locale)}`
                : dueMistakeCount > 0
                  ? locale === "en"
                    ? "Each mastered mistake awards +25 XP and updates your BKT knowledge graph."
                    : `每掌握 1 道错题奖励 +${STUDENT_XP_REWARDS.mistakeReview} XP，并实时更新你的 BKT 知识掌握度。`
                  : locale === "en"
                    ? "Practice OER textbook problems or review weak nodes to boost mastery."
                    : "可以前往教材习题或知识图谱巩固薄弱节点。"}
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {heroAssignment ? (
                <button
                  type="button"
                  onClick={() => onOpenAssignment(heroAssignment.id)}
                  className="ll-pressable inline-flex items-center gap-1.5 rounded-lg bg-[var(--ll-pen)] px-4 py-2 text-xs font-semibold text-[var(--role-primary-ink)] shadow-xs transition hover:bg-[var(--ll-pen-hover)]"
                >
                  {heroAssignment.submissionStatus === "returned"
                    ? locale === "en"
                      ? "Revise Now"
                      : "立即订正"
                    : t.student.startNowBtn}
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              ) : dueMistakeCount > 0 ? (
                <button
                  type="button"
                  onClick={() => (onOpenDueMistakes ? onOpenDueMistakes() : onOpenTab("mistakes"))}
                  className="ll-pressable inline-flex items-center gap-1.5 rounded-lg bg-[var(--ll-pen)] px-4 py-2 text-xs font-semibold text-[var(--role-primary-ink)] shadow-xs transition hover:bg-[var(--ll-pen-hover)]"
                >
                  {locale === "en" ? "Start Mistake Review" : "立即复习错题"}
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenTab("progress")}
                  className="ll-pressable inline-flex items-center gap-1.5 rounded-lg bg-[var(--ll-pen)] px-4 py-2 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:bg-[var(--ll-pen-hover)]"
                >
                  {locale === "en" ? "Open Knowledge Graph" : "查看知识图谱"}
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
          <div className="shrink-0 self-center">
            <StudentHeroMathVisual subject={heroSubject} className="h-24 w-32" />
          </div>
        </Paper>
      )}

      {/* In-Place Contextual AI Today's Study Plan & Weak-Point Action Card */}
      <InlineContextualAgentBar
        slotId="student-overview-ai"
        role="student"
        socraticGuardrail
        title={
          locale === "en"
            ? "AI Today's Study Plan & Weak-Point Actions"
            : "原位 AI 今日学习规划与薄弱点行动卡片"
        }
        subtitle={
          showColdStartJoinCard
            ? locale === "en"
              ? "Even before joining a class, you can plan self-study goals or preview textbook topics right here"
              : "暂未加入班级时，也可直接在这里规划自主预习目标或梳理学科学习节奏"
            : locale === "en"
              ? "Generate a realistic study schedule or focus tips right here based on your pending tasks"
              : "结合你今天的待交作业、到期错题与知识掌握度，就地生成行动建议"
        }
        actions={
          showColdStartJoinCard
            ? [
                {
                  id: "self-study-plan",
                  label: locale === "en" ? "30-Min Self-Study Plan" : "制定 30 分钟自主学习计划",
                  prompt:
                    locale === "en"
                      ? "I haven't joined a class yet. Help me create a gentle 30-minute self-study warm-up plan with 1 guiding question to pick today's focus."
                      : "我暂时还没有加入班级，请帮我制定一份轻松可执行的 30 分钟自主预习与巩固计划，并用 1 个小问题引导我确定今天的学习重点。",
                },
                {
                  id: "textbook-preview",
                  label: locale === "en" ? "Textbook Preview Tips" : "新学期教材预习建议",
                  prompt:
                    locale === "en"
                      ? "Give me a concise 3-step method to preview a new textbook chapter effectively using Socratic self-questioning."
                      : "请给我一套 3 步高效教材预习方法，并用苏格拉底式自问清单帮我检验是否真正看懂。",
                },
                {
                  id: "study-habits",
                  label: locale === "en" ? "Build Mistake Notebook" : "错题整理起步指南",
                  prompt:
                    locale === "en"
                      ? "How should I organize my mistake notebook from day one so spaced review works best?"
                      : "如果我从零开始建立错题本，应该如何记录思路与错因才能让后续间隔复习最高效？",
                },
              ]
            : [
                {
                  id: "today-plan",
                  label: locale === "en" ? "Today's 30-Min Plan" : "生成今日 30 分钟学习规划",
                  prompt:
                    locale === "en"
                      ? `Create a focused 30-minute study plan for me today. Pending assignments: ${taskCounts.pendingCount}, returned for revision: ${taskCounts.returnedCount}, due mistakes: ${dueMistakeCount}.`
                      : `请结合我当前的学习状态（待完成作业 ${taskCounts.pendingCount} 项、待订正 ${taskCounts.returnedCount} 项、到期错题 ${dueMistakeCount} 道），帮我制定一份轻松可执行的今日 30 分钟学习规划。`,
                },
                {
                  id: "weak-points",
                  label: locale === "en" ? "Focus Weak Points" : "梳理当前薄弱点行动",
                  prompt:
                    locale === "en"
                      ? "Identify my top 2 weak knowledge points and suggest gentle step-by-step review actions without giving away direct answers."
                      : "请帮我梳理当前最需要巩固的 2 个薄弱知识点，并给出循序渐进的复习步骤建议。",
                },
                {
                  id: "mistake-checklist",
                  label: locale === "en" ? "Mistake Review Order" : "错题复盘顺序建议",
                  prompt:
                    locale === "en"
                      ? "Suggest the best order to review my mistakes today and 1 self-check question to verify mastery."
                      : "请给我一个今天的错题复盘顺序建议，并附 1 个帮我自查是否真正掌握的苏格拉底小问题。",
                },
              ]
        }
        testId="student-overview-inline-ai"
      />

      {/* Row 1: Asymmetric 12-Column Looseleaf Study Desk (Left: Main Looseleaf Paper Tasks; Right: BKT Weak Points, Schedule, Notices & Encouragements) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left Column: Main Looseleaf Paper — Today's Pending Homework & Quizzes */}
        <Paper
          variant="plain"
          elevation="paper"
          punchedMargin
          className="p-5 lg:col-span-7 xl:col-span-8"
        >
          <div className="mb-4 flex items-center justify-between gap-2 border-b border-[var(--ll-border-subtle)] pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <ClipboardCheck className="h-5 w-5 text-[var(--ll-pen)]" />
              <h2 className="text-base font-bold text-[var(--ll-ink)]">{t.student.todayTasksTitle}</h2>
              {assignments.length > 0 && (
                <Stamp
                  tone={taskCounts.pendingCount > 0 ? "amber" : "green"}
                  data-testid="today-tasks-badge"
                  className="tabular-nums"
                >
                  {locale === "en"
                    ? `${taskCounts.pendingCount} pending · ${assignments.length} total`
                    : `待办 ${taskCounts.pendingCount} 项 · 共 ${assignments.length} 项`}
                </Stamp>
              )}
            </div>
            <button
              type="button"
              onClick={() => onOpenTab("homework")}
              className="text-xs font-semibold text-[var(--ll-pen)] transition hover:opacity-80"
            >
              {t.student.viewAllTasks} →
            </button>
          </div>

          {loadingHub && !hub ? (
            <CardListSkeleton count={3} />
          ) : todayTasks.length === 0 ? (
            <EmptyState
              illustration="assignments"
              title={t.student.todayTasksEmpty}
              compact
              action={
                <button
                  type="button"
                  onClick={() => onOpenTab("homework")}
                  className="rounded-lg bg-[var(--ll-pen)] px-3 py-1.5 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:bg-[var(--ll-pen-hover)]"
                >
                  {t.student.viewAllTasks}
                </button>
              }
            />
          ) : (
            <ContentFadeIn className="space-y-3">
              {todayTasks.map((asg) => {
                const isReturned = asg.submissionStatus === "returned";
                const isPending = asg.submissionStatus === "pending";
                const needsAction = isReturned || isPending;
                const statusStamp: { label: string; tone: "red" | "green" | "blue" | "amber" } = isReturned
                  ? {
                      label: locale === "en" ? "Needs Revision" : "待订正",
                      tone: "red",
                    }
                  : asg.submissionStatus === "graded"
                    ? {
                        label: t.common.submissionGraded,
                        tone: "green",
                      }
                    : asg.submissionStatus === "submitted"
                      ? {
                          label: t.common.submissionSubmitted,
                          tone: "blue",
                        }
                      : asg.submissionStatus === "late"
                        ? {
                            label: t.common.submissionLate,
                            tone: "red",
                          }
                        : {
                            label: t.common.submissionPending,
                            tone: "amber",
                          };

                return (
                  <Paper
                    key={asg.id}
                    variant="plain"
                    elevation="slip"
                    onClick={() => onOpenAssignment(asg.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onOpenAssignment(asg.id);
                      }
                    }}
                    className={`ll-pressable cursor-pointer p-4 transition ${
                      isReturned
                        ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)]/55 hover:border-[var(--ll-stamp-red)]"
                        : isPending
                          ? "border-[var(--tone-warning-border)] bg-[var(--ll-paper-note)] hover:border-[var(--ll-pen)]"
                          : "border-[var(--ll-border)] bg-[var(--ll-paper)] hover:border-[var(--ll-pen)]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-md border border-[var(--ll-border)] bg-[var(--ll-paper-2)] px-2 py-0.5 text-xs font-medium text-[var(--ll-ink-soft)]">
                            {asg.assignmentType === "quiz"
                              ? t.student.quizBadge
                              : t.student.homeworkBadge}
                          </span>
                          <span className="text-xs font-semibold text-[var(--ll-pen)]">
                            {pick(asg.courseNameZh, asg.courseNameEn)}
                          </span>
                          {asg.isOverdue && (
                            <Stamp tone="red">{t.student.overdueBadge}</Stamp>
                          )}
                        </div>
                        <h3 className="text-sm font-bold text-[var(--ll-ink)] sm:text-base">
                          {pick(asg.titleZh, asg.titleEn)}
                        </h3>
                        {isReturned && asg.returnReason && (
                          <p className="mt-1 line-clamp-2 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--ll-paper)] px-2.5 py-1.5 text-xs text-[var(--tone-danger-ink)]">
                            <span className="font-semibold">
                              {locale === "en" ? "Teacher note: " : "打回原因："}
                            </span>
                            {asg.returnReason}
                          </p>
                        )}
                      </div>
                      <Stamp tone={statusStamp.tone} className="shrink-0">
                        {statusStamp.label}
                      </Stamp>
                    </div>

                    {needsAction ? (
                      <>
                        <p className="mt-1.5 inline-flex items-center gap-1 text-xs text-[var(--ll-ink-muted)] tabular-nums">
                          <Clock className="h-3.5 w-3.5" />
                          {t.common.dueDate}: {formatLocalDate(asg.dueAt, locale)}
                        </p>
                        <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenAssignment(asg.id);
                            }}
                            className={
                              isReturned
                                ? "ll-pressable rounded-lg bg-[var(--ll-stamp-red)] px-4 py-2 text-xs font-semibold text-[var(--role-primary-ink)] shadow-2xs transition hover:opacity-90"
                                : "ll-pressable rounded-lg bg-[var(--ll-pen)] px-4 py-2 text-xs font-semibold text-[var(--role-primary-ink)] shadow-2xs transition hover:bg-[var(--ll-pen-hover)]"
                            }
                          >
                            {isReturned
                              ? locale === "en"
                                ? "Revise Now"
                                : "去订正"
                              : t.student.startNowBtn}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onStartTutor({
                                subject: pick(asg.courseNameZh, asg.courseNameEn),
                                assignmentId: asg.id,
                              });
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ll-border-strong)] bg-[var(--ll-paper)] px-3.5 py-2 text-xs font-medium text-[var(--ll-pen)] transition hover:bg-[var(--ll-pen-soft)]"
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                            {t.student.askTutorBtn}
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ll-ink-muted)]">
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Clock className="h-3.5 w-3.5" />
                          {t.common.dueDate}: {formatLocalDate(asg.dueAt, locale)}
                        </span>
                        <div className="flex items-center gap-2.5">
                          {typeof asg.score === "number" && (
                            <Stamp tone="red" className="tabular-nums">
                              {asg.score}/{asg.maxScore}
                            </Stamp>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onStartTutor({
                                subject: pick(asg.courseNameZh, asg.courseNameEn),
                                assignmentId: asg.id,
                              });
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-[var(--ll-pen-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--ll-pen)] transition hover:opacity-90"
                          >
                            <Sparkles className="h-3 w-3" />
                            {t.student.askTutorBtn}
                          </button>
                        </div>
                      </div>
                    )}
                  </Paper>
                );
              })}
              {assignments.length > todayTasks.length && (
                <>
                  <DividerRule dashed className="my-1" />
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--ll-border)] bg-[var(--ll-paper-2)] px-3.5 py-2 text-xs text-[var(--ll-ink-soft)]">
                  <span className="tabular-nums">
                    {locale === "en"
                      ? `Showing top ${todayTasks.length} of ${assignments.length} assignments (sorted by due date)`
                      : `已展示前 ${todayTasks.length} / 共 ${assignments.length} 项作业（按截止时间优先排列）`}
                  </span>
                  <button
                    type="button"
                    onClick={() => onOpenTab("homework")}
                    className="font-semibold text-[var(--ll-pen)] hover:underline"
                  >
                    {t.student.viewAllTasks} →
                  </button>
                </div>
                </>
              )}
            </ContentFadeIn>
          )}
        </Paper>

        {/* Right Column: Index Cards & Sticky Notes (BKT Weak Points, Today's Schedule, Notices, Encouragements) */}
        <div className="space-y-4 lg:col-span-5 xl:col-span-4">
          {/* Real BKT Knowledge Mastery Path (Top 3 Weak / Active Nodes) */}
          <IndexCard
            ribbon="green"
            data-testid="student-bkt-mastery-path"
            className="p-4"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[var(--ll-stamp-green)]" />
                <h2 className="text-sm font-bold text-[var(--ll-ink)]">
                  {locale === "en" ? "Knowledge Mastery Path (BKT)" : "知识点掌握路径"}
                </h2>
                {hub?.knowledgeMastery && hub.knowledgeMastery.totalNodes > 0 && (
                  <Stamp tone="green" className="tabular-nums">
                    {locale === "en"
                      ? `${hub.knowledgeMastery.masteredCount}/${hub.knowledgeMastery.totalNodes} mastered`
                      : `已掌握 ${hub.knowledgeMastery.masteredCount}/${hub.knowledgeMastery.totalNodes}`}
                  </Stamp>
                )}
              </div>
              <button
                type="button"
                onClick={() => onOpenTab("progress")}
                className="text-xs font-semibold text-[var(--ll-pen)] transition hover:opacity-80"
              >
                {locale === "en" ? "View full graph →" : "查看完整图谱 →"}
              </button>
            </div>

            {masteryPathNodes.length === 0 ? (
              <div
                data-testid="bkt-mastery-empty"
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--ll-border)] bg-[var(--ll-paper-2)] px-3.5 py-3 text-xs text-[var(--ll-ink-soft)]"
              >
                <p>
                  {locale === "en"
                    ? "No BKT mastery observations yet. Complete textbook exercises, practice sessions, or graded assignments to build your real mastery path."
                    : "暂无真实知识点掌握观测记录。完成课本习题、变式练习或老师批改作业后，系统将基于 BKT 模型实时点亮你的掌握路径。"}
                </p>
                <button
                  type="button"
                  onClick={() => onOpenTab("textbooks")}
                  className="shrink-0 rounded-lg border border-[var(--ll-border-strong)] bg-[var(--ll-paper)] px-3 py-1.5 text-xs font-semibold text-[var(--ll-pen)] transition hover:bg-[var(--ll-pen-soft)]"
                >
                  {locale === "en" ? "Start Practice" : "去做题积累"}
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                {(showAllMasteryNodes ? masteryPathNodes : masteryPathNodes.slice(0, 3)).map((node) => {
                  const badge =
                    node.status === "mastered"
                      ? {
                          label: locale === "en" ? "Mastered" : "已掌握",
                          tone: "green" as const,
                          barCls: "bg-[var(--ll-stamp-green)]",
                        }
                      : node.status === "in_progress"
                        ? {
                            label: locale === "en" ? "In Progress" : "学习中",
                            tone: "amber" as const,
                            barCls: "bg-[var(--ll-stamp-amber)]",
                          }
                        : {
                            label: locale === "en" ? "Upcoming" : "待学习",
                            tone: "ink" as const,
                            barCls: "bg-[var(--ll-ink-faint)]",
                          };
                  return (
                    <div
                      key={node.id}
                      data-testid={`mastery-node-${node.status}`}
                      className="rounded-lg border border-[var(--ll-border-subtle)] bg-[var(--ll-paper-2)] p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="text-xs font-medium text-[var(--ll-pen)]">
                            {node.subjectLabel}
                          </span>
                          <p className="truncate text-xs font-bold text-[var(--ll-ink)]">{node.label}</p>
                        </div>
                        <Stamp tone={badge.tone} className="shrink-0">
                          {badge.label}
                        </Stamp>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--ll-border)]">
                        <div
                          className={`h-full rounded-full transition-[width] ${badge.barCls}`}
                          style={{ width: `${Math.max(6, node.pKnowPercent)}%` }}
                        />
                      </div>
                      <div className="mt-1.5 flex items-center justify-between text-xs text-[var(--ll-ink-muted)] tabular-nums">
                        <span>
                          {locale === "en"
                            ? `Mastery ${node.pKnowPercent}%`
                            : `掌握度 ${node.pKnowPercent}%`}
                        </span>
                        <span>
                          {locale === "en"
                            ? `${node.attempts} attempt(s)`
                            : `观测 ${node.attempts} 次`}
                        </span>
                      </div>
                    </div>
                  );
                })}
                {masteryPathNodes.length > 3 && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      data-testid="toggle-all-mastery-nodes"
                      onClick={() => setShowAllMasteryNodes((v) => !v)}
                      className="text-xs font-semibold text-[var(--ll-ink-soft)] transition hover:text-[var(--ll-ink)]"
                    >
                      {showAllMasteryNodes
                        ? locale === "en"
                          ? "Show fewer"
                          : "收起部分节点"
                        : locale === "en"
                          ? `Show all ${masteryPathNodes.length} nodes`
                          : `展开全部 ${masteryPathNodes.length} 个知识点`}
                    </button>
                  </div>
                )}
              </div>
            )}
          </IndexCard>

          {/* Today's Compact Schedule */}
          <IndexCard ribbon="pen" className="p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-[var(--ll-pen)]" />
                <h2 className="text-sm font-bold text-[var(--ll-ink)]">
                  {t.student.todayScheduleAndAiTitle}
                </h2>
              </div>
              {todaySlots.length > 0 && (
                <span className="text-xs font-medium text-[var(--ll-ink-muted)] tabular-nums">
                  {locale === "en" ? `${todaySlots.length} classes` : `共 ${todaySlots.length} 节`}
                </span>
              )}
            </div>

            {visibleTodaySlots.length === 0 ? (
              <div className="space-y-2 rounded-lg bg-[var(--ll-paper-2)] px-3 py-2.5 text-xs text-[var(--ll-ink-soft)]">
                <p className="font-medium text-[var(--ll-ink)]">
                  {locale === "en" ? "No classes scheduled today" : "今日无排课"}
                </p>
                <p>{t.student.todayScheduleEmpty}</p>
                {nextUpcomingSlot && (
                  <p className="rounded-md border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2.5 py-1.5 text-xs text-[var(--tone-success-ink)]">
                    <span className="font-semibold">
                      {locale === "en" ? "Next class: " : "下一次有课："}
                    </span>
                    {dayLabel[nextUpcomingSlot.dayOfWeek]} {nextUpcomingSlot.slot.startTime}{" "}
                    {formatBilingualText(locale, nextUpcomingSlot.slot.subject)}
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <ul className="space-y-2" data-testid="today-schedule-list">
                  {visibleTodaySlots.map(({ slot, status, startsInMinutes }) => {
                    const countdownText =
                      startsInMinutes !== null
                        ? startsInMinutes >= 60
                          ? locale === "en"
                            ? `In ${Math.floor(startsInMinutes / 60)}h ${startsInMinutes % 60}m`
                            : `${Math.floor(startsInMinutes / 60)}小时${startsInMinutes % 60}分后`
                          : locale === "en"
                            ? `In ${startsInMinutes}m`
                            : `${startsInMinutes}分钟后`
                        : null;
                    const ovMeta = overrideBadgeMeta(slot.overrideType);
                    const isCancelledSlot = status === "cancelled" || slot.isCancelled;
                    const subTeacher = pick(slot.overrideTeacherName, slot.overrideTeacherNameEn);
                    return (
                      <li
                        key={slot.id}
                        className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                          isCancelledSlot
                            ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)]/60 text-[var(--tone-danger-ink)]"
                            : status === "in_progress"
                              ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                              : status === "ended"
                                ? "border-transparent bg-[var(--ll-paper-2)] text-[var(--ll-ink-muted)]"
                                : "border-[var(--ll-border-subtle)] bg-[var(--ll-paper)] text-[var(--ll-ink)]"
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span
                              className={`font-mono text-xs font-semibold tabular-nums ${
                                isCancelledSlot || status === "ended"
                                  ? "line-through text-[var(--ll-ink-muted)]"
                                  : status === "in_progress"
                                    ? "text-[var(--tone-success-ink)]"
                                    : "text-[var(--ll-ink-soft)]"
                              }`}
                            >
                              {slot.startTime}–{slot.endTime}
                            </span>
                            {slot.room && (
                              <span className="text-xs text-[var(--ll-ink-muted)]">
                                ·{" "}
                                {slot.originalRoom && slot.originalRoom !== slot.room ? (
                                  <>
                                    <span className="line-through opacity-60">{slot.originalRoom}</span>{" "}
                                    <span className="font-semibold text-[var(--tone-warning-ink)]">{slot.room}</span>
                                  </>
                                ) : (
                                  slot.room
                                )}
                              </span>
                            )}
                            {ovMeta && (
                              <span
                                data-testid={`timetable-override-${slot.overrideType}`}
                                className={`rounded-full px-1.5 py-0.5 text-xs font-semibold ${ovMeta.cls}`}
                              >
                                {ovMeta.label}
                              </span>
                            )}
                          </div>
                          <p
                            className={`break-words text-xs font-semibold leading-snug ${
                              isCancelledSlot || status === "ended" ? "line-through text-[var(--ll-ink-muted)]" : ""
                            }`}
                          >
                            {formatBilingualText(locale, slot.subject)}
                          </p>
                          {(subTeacher || slot.overrideReason) && (
                            <p className="text-xs text-[var(--ll-ink-soft)]">
                              {subTeacher
                                ? locale === "en"
                                  ? `Sub: ${subTeacher}`
                                  : `代课：${subTeacher}`
                                : ""}
                              {subTeacher && slot.overrideReason ? " · " : ""}
                              {slot.overrideReason}
                            </p>
                          )}
                        </div>
                        <span
                          className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${
                            isCancelledSlot
                              ? "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                              : status === "in_progress"
                                ? "bg-[var(--ll-pen)] text-[var(--role-primary-ink)]"
                                : status === "ended"
                                  ? "bg-[var(--ll-paper)] text-[var(--ll-ink-muted)]"
                                  : countdownText
                                    ? "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                                    : "text-[var(--ll-ink-muted)]"
                          }`}
                        >
                          {isCancelledSlot
                            ? locale === "en"
                              ? "Cancelled"
                              : "已停课"
                            : status === "in_progress"
                              ? locale === "en"
                                ? "In Progress"
                                : "上课中"
                              : status === "ended"
                                ? locale === "en"
                                  ? "Ended"
                                  : "已结束"
                                : countdownText ?? (slot.room || dayLabel[slot.dayOfWeek])}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                {todaySlots.length > 4 && (
                  <button
                    type="button"
                    data-testid="toggle-all-today-slots"
                    onClick={() => setShowAllTodaySlots((prev) => !prev)}
                    className="w-full rounded-lg border border-[var(--ll-border)] bg-[var(--ll-paper-2)] px-3 py-1.5 text-center text-xs font-semibold text-[var(--ll-ink-soft)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ll-ink)]"
                  >
                    {showAllTodaySlots
                      ? locale === "en"
                        ? "Collapse schedule"
                        : "收起课表"
                      : locale === "en"
                        ? `Show all ${todaySlots.length} classes`
                        : `展开全部 ${todaySlots.length} 节课`}
                  </button>
                )}
              </div>
            )}
          </IndexCard>

          {/* Class Latest Notices */}
          <IndexCard ribbon="amber" className="p-4">
            <div className="mb-3 flex items-center gap-2">
              <Megaphone className="h-4 w-4 text-[var(--ll-stamp-amber)]" />
              <h2 className="text-sm font-bold text-[var(--ll-ink)]">{t.student.recentNoticesTitle}</h2>
            </div>
            {announcements.length === 0 ? (
              <EmptyState illustration="notifications" title={t.common.noData} compact />
            ) : (
              <div className="space-y-2.5">
                {announcements.slice(0, 3).map((ann) => (
                  <article
                    key={ann.id}
                    className={`rounded-lg border p-3 ${
                      ann.isPinned
                        ? "border-[var(--ll-sticky-yellow-border)] bg-[var(--ll-sticky-yellow)]"
                        : "border-[var(--ll-border-subtle)] bg-[var(--ll-paper-2)]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-xs font-bold leading-snug text-[var(--ll-ink)]">
                        {formatBilingualText(locale, ann.titleZh, ann.titleEn)}
                      </h3>
                      <div className="flex shrink-0 items-center gap-1">
                        {ann.isPinned && (
                          <Stamp tone="amber">
                            <Pin className="h-2.5 w-2.5" />
                            {t.teacher.annPinnedBadge}
                          </Stamp>
                        )}
                        {ann.priority !== "normal" && (
                          <Stamp tone={ann.priority === "urgent" ? "red" : "amber"}>
                            {ann.priority === "urgent"
                              ? t.common.priorityUrgent
                              : t.common.priorityImportant}
                          </Stamp>
                        )}
                      </div>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-[var(--ll-ink-soft)]">
                      {pick(ann.bodyZh, ann.bodyEn)}
                    </p>
                    <p className="mt-2 text-xs text-[var(--ll-ink-muted)] tabular-nums">
                      {pick(ann.authorName, ann.authorNameEn)} ·{" "}
                      {formatLocalDate(ann.publishedAt, locale)}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </IndexCard>

          {/* Classroom Highlights & Family Encouragement Stickers */}
          {!showColdStartJoinCard && <StudentEncouragementsCard />}
        </div>
      </div>

      {/* Row 2: Weekly Class Timetable (Progressive Disclosure) */}
      <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xs">
        <button
          type="button"
          data-testid="toggle-weekly-timetable"
          onClick={() => setWeeklyTimetableExpanded((prev) => !prev)}
          aria-expanded={weeklyTimetableExpanded}
          className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
        >
          <div className="flex items-center gap-2.5">
            <Calendar className="h-4 w-4 text-[var(--role-primary)]" />
            <h2 className="text-sm font-semibold text-[var(--ink-primary)]">
              {t.student.weeklyTimetableTitle}
            </h2>
            <span className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)] tabular-nums">
              {timetable.length}
            </span>
          </div>
          <ChevronDown
            className={`h-4 w-4 text-[var(--ink-muted)] transition-transform ${
              weeklyTimetableExpanded ? "rotate-180" : ""
            }`}
          />
        </button>

        {weeklyTimetableExpanded && (
          <div className="border-t border-[var(--surface-border)] p-5">
            {timetable.length === 0 ? (
              <EmptyState illustration="schedule" title={t.student.weeklyTimetableEmpty} compact />
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {(() => {
              const weekDateKeys = getWeekDateKeys();
              return activeWeekDays.map((day) => {
              const dayDateKey = weekDateKeys[day];
              const baseDaySlots = timetable.filter((s) => s.dayOfWeek === day);
              const slots = mergeTimetableSlotsWithOverrides(
                baseDaySlots,
                hub?.timetableOverrides,
                dayDateKey,
              );
              const isTodayColumn = day === todayDow;
              return (
                <div
                  key={day}
                  className={`rounded-xl border p-3 ${
                    isTodayColumn
                      ? "border-emerald-400 bg-emerald-50/60 ring-1 ring-emerald-200"
                      : "border-[var(--student-soft-border)] bg-[var(--student-soft-card)]"
                  }`}
                >
                  <div className="mb-2.5 flex items-center justify-between border-b border-[var(--student-soft-border)] pb-1.5">
                    <p
                      className={`text-xs font-bold ${
                        isTodayColumn ? "text-emerald-800" : "text-[var(--ink-secondary)]"
                      }`}
                    >
                      {dayLabel[day]}
                    </p>
                    {isTodayColumn && (
                      <span className="rounded-full bg-[var(--role-primary)] px-2 py-0.5 text-xs font-semibold text-[var(--role-primary-ink)]">
                        {locale === "en" ? "Today" : "今天"}
                      </span>
                    )}
                  </div>
                  {slots.length === 0 ? (
                    <p className="text-xs text-[var(--ink-muted)]">—</p>
                  ) : (
                    <div className="space-y-2">
                      {slots.map((slot) => {
                        const hasOverride = Boolean(slot.overrideType);
                        const ovMeta = hasOverride ? overrideBadgeMeta(slot.overrideType) : null;
                        const subTeacher = hasOverride
                          ? pick(slot.overrideTeacherName, slot.overrideTeacherNameEn)
                          : "";
                        return (
                          <div
                            key={slot.id}
                            data-override-type={slot.overrideType ?? undefined}
                            className={`rounded-lg border p-2.5 shadow-2xs ${
                              slot.isCancelled
                                ? "border-rose-200 bg-rose-50/70"
                                : "border-emerald-100 bg-[var(--surface-card)]"
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <p
                                className={`text-xs font-semibold tabular-nums ${
                                  slot.isCancelled
                                    ? "line-through text-rose-600"
                                    : "text-emerald-700"
                                }`}
                              >
                                {slot.startTime}–{slot.endTime}
                                {slot.periodLabel
                                  ? ` · ${formatBilingualText(locale, slot.periodLabel)}`
                                  : ""}
                              </p>
                              {ovMeta && (
                                <span
                                  className={`rounded-full px-1.5 py-0.5 text-xs font-semibold ${ovMeta.cls}`}
                                >
                                  {ovMeta.label}
                                </span>
                              )}
                            </div>
                            <p
                              className={`mt-0.5 text-xs font-semibold ${
                                slot.isCancelled
                                  ? "line-through text-[var(--ink-muted)]"
                                  : "text-[var(--ink-primary)]"
                              }`}
                            >
                              {formatBilingualText(locale, slot.subject)}
                            </p>
                            <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                              {slot.room ? `${t.common.roomLabel} ${slot.room}` : ""}
                              {slot.room && (subTeacher || slot.overrideReason || slot.note)
                                ? " · "
                                : ""}
                              {subTeacher
                                ? `${locale === "en" ? "Sub: " : "代课："}${subTeacher}`
                                : ""}
                              {subTeacher && (slot.overrideReason || slot.note) ? " · " : ""}
                              {(hasOverride && slot.overrideReason) || slot.note}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
              });
            })()}
            </div>
            )}
          </div>
        )}
      </section>

      {/* Row 3: Class Materials / Lesson Resources (Progressive Disclosure) */}
      <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xs">
        <button
          type="button"
          data-testid="toggle-class-materials"
          onClick={() => setClassMaterialsExpanded((prev) => !prev)}
          aria-expanded={classMaterialsExpanded}
          className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
        >
          <div className="flex items-center gap-2.5">
            <BookOpen className="h-4 w-4 text-[var(--role-primary)]" />
            <h2 className="text-sm font-semibold text-[var(--ink-primary)]">
              {t.student.classMaterialsTitle}
            </h2>
            <span className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)] tabular-nums">
              {materials.length + r2Materials.length}
            </span>
          </div>
          <ChevronDown
            className={`h-4 w-4 text-[var(--ink-muted)] transition-transform ${
              classMaterialsExpanded ? "rotate-180" : ""
            }`}
          />
        </button>

        {classMaterialsExpanded && (
          <div className="border-t border-[var(--surface-border)] p-5">
            {materials.length === 0 && r2Materials.length === 0 ? (
              <EmptyState illustration="assignments" title={t.student.classMaterialsEmpty} compact />
            ) : (
              <div className="space-y-4">
            {materials.map((lp) => (
              <div
                key={lp.id}
                className="rounded-xl border border-[var(--student-soft-border)] bg-[var(--student-soft-card)] p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">
                      {formatBilingualText(locale, lp.subject)}
                    </span>
                    <h3 className="mt-1.5 text-sm font-bold text-[var(--ink-primary)]">
                      {formatBilingualText(locale, lp.topic)}
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                      {pick(lp.className, lp.classNameEn)} · {t.common.teacherLabel}:{" "}
                      {pick(lp.teacherName, lp.teacherNameEn)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onStartTutor({ subject: lp.subject })}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {t.student.askTutorBtn}
                  </button>
                </div>

                {lp.keyPoints.length > 0 && (
                  <div className="mt-3">
                    <p className="text-xs font-semibold text-[var(--ink-secondary)]">{t.student.keyPointsLabel}</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-[var(--ink-secondary)]">
                      {lp.keyPoints.map((kp, i) => (
                        <li key={i}>{kp}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {lp.attachmentKeys.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {lp.attachmentKeys.map((key) => {
                      const filename = key.split("/").pop() || key;
                      return (
                        <a
                          key={key}
                          href={buildStorageDownloadUrl(key)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:border-emerald-300 hover:text-emerald-700"
                        >
                          <Download className="h-3.5 w-3.5 text-emerald-600" />
                          <span>{filename}</span>
                        </a>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}

            {r2Materials.length > 0 && (
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {r2Materials.map((file) => (
                  <a
                    key={file.key}
                    href={buildStorageDownloadUrl(file.key)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] p-3 text-xs transition hover:border-emerald-300 hover:bg-emerald-50/30"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <FileText className="h-4 w-4 shrink-0 text-emerald-600" />
                      <span className="truncate font-medium text-[var(--ink-primary)]">{file.filename}</span>
                    </div>
                    <Download className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                  </a>
                ))}
              </div>
            )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Row 4: Collapsible Administrative Section (Join Class + Parent Link Code) */}
      <section className="rounded-2xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] shadow-2xs">
        <button
          type="button"
          onClick={() => setAdminExpanded((prev) => !prev)}
          aria-expanded={adminExpanded}
          className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left transition hover:bg-[var(--surface-hover)]"
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--surface-muted)] text-[var(--ink-secondary)]">
              <Settings2 className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[var(--ink-primary)]">{t.student.adminToolsTitle}</h2>
              <p className="text-xs text-[var(--ink-muted)]">{t.student.adminToolsExpandHint}</p>
            </div>
          </div>
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-[var(--ink-muted)] transition-transform ${
              adminExpanded ? "rotate-180" : ""
            }`}
          />
        </button>

        {adminExpanded && (
          <div className="grid gap-5 border-t border-[var(--student-soft-border)] p-5 lg:grid-cols-2">
            {/* Enrolled Classes & Join Class */}
            <div className="rounded-xl border border-[var(--student-soft-border)] bg-[var(--student-soft-card)] p-4">
              <div className="mb-3 flex items-center gap-2">
                <Users className="h-4 w-4 text-emerald-600" />
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">{t.student.myClassesTitle}</h3>
              </div>

              {!showColdStartJoinCard && (
                <>
                  <form onSubmit={handleJoinClass} className="mb-3 flex gap-2">
                    <input
                      type="text"
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                      placeholder={t.student.joinClassPlaceholder}
                      className="flex-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 py-2 font-mono text-xs uppercase focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                    />
                    <button
                      type="submit"
                      disabled={joining || !inviteCode.trim()}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-2 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>{joining ? t.student.joiningClass : t.student.joinClassButton}</span>
                    </button>
                  </form>

                  {joinNotice && (
                    <p className="mb-3 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                      <CheckCircle2 className="h-4 w-4" />
                      {joinNotice}
                    </p>
                  )}
                  {joinError && <p className="mb-3 text-xs font-medium text-rose-600">{joinError}</p>}
                </>
              )}

              {enrolledClasses.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)]">{t.student.noEnrolledClasses}</p>
              ) : (
                <div className="space-y-2">
                  {enrolledClasses.map((cls) => (
                    <div
                      key={cls.id}
                      className="flex items-center justify-between rounded-xl border border-[var(--student-soft-border)] bg-[var(--surface-card)] p-3"
                    >
                      <div>
                        <p className="text-xs font-semibold text-[var(--ink-primary)]">
                          {pick(cls.className, cls.classNameEn)}
                        </p>
                        <p className="text-xs text-[var(--ink-muted)]">
                          {t.stages[cls.stage]} · {formatGradeLevel(cls.gradeLevel, locale)} ·{" "}
                          {cls.academicYear}
                        </p>
                      </div>
                      <span className="text-xs font-medium text-emerald-700 tabular-nums">
                        {cls.studentCount} {t.common.studentsUnit}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Parent Link Code */}
            <div className="rounded-xl border border-[var(--student-soft-border)] bg-[var(--student-soft-card)] p-4">
              <div className="mb-2 flex items-center gap-2">
                <Link2 className="h-4 w-4 text-emerald-600" />
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                  {t.student.parentLinkTitle}
                </h3>
              </div>
              <p className="text-xs leading-relaxed text-[var(--ink-muted)]">
                {t.student.parentLinkSubtitle}
              </p>

              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={generatingLink}
                  onClick={() => void handleGenerateParentLinkCode()}
                  className="ll-pressable inline-flex items-center gap-1.5 rounded-lg bg-[var(--ll-pen)] px-4 py-2 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:bg-[var(--ll-pen-hover)] disabled:opacity-50"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  <span>
                    {generatingLink ? t.student.generatingLinkCode : t.student.generateLinkCode}
                  </span>
                </button>
              </div>

              {linkError && <p className="mt-2.5 text-xs font-medium text-rose-600">{linkError}</p>}

              {displayedLinkCode && (
                <div className="mt-3 flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3">
                  <div>
                    <p className="text-xs font-medium text-emerald-700">
                      {t.student.activeLinkCodeLabel}
                    </p>
                    <code className="mt-0.5 block font-mono text-base font-bold tracking-wider text-emerald-900 tabular-nums">
                      {displayedLinkCode}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy(displayedLinkCode)}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-[var(--surface-card)] px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    <span>
                      {copiedCode === displayedLinkCode ? t.teacher.copied : t.teacher.copyCode}
                    </span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
