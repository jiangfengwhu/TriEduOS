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
  Layers,
  Link2,
  Megaphone,
  Pin,
  PlayCircle,
  Settings2,
  Sparkles,
  TrendingUp,
  Users,
  Zap,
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
import { formatGradeLevel, formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import {
  analyzeTodaySchedule,
  sortStudentOverviewTasks,
  WEEK_DAYS,
} from "../../lib/student-daily-flow";
import {
  StudentHeroMathVisual,
  StudentMasteryRingSvg,
} from "../common/EduIllustrations";
import { EmptyState } from "../ui/EmptyState";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";
import type { TutorLaunchContext } from "./SocraticTutorPanel";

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

interface MasteryPathNode {
  id: string;
  label: string;
  status: "mastered" | "in_progress" | "upcoming";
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
  const totalMistakeCount = hub?.mistakesSummary?.total ?? 0;
  const masteredMistakeCount = hub?.mistakesSummary?.mastered ?? 0;
  const memoryRetentionPercent =
    totalMistakeCount > 0
      ? Math.round((masteredMistakeCount / totalMistakeCount) * 100)
      : 100;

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
  const enrolledClasses = useMemo(
    () => hub?.enrolledClasses ?? dashboard.classes,
    [hub, dashboard.classes],
  );

  // Minute-level live clock for today's schedule status & countdown (cleaned up on unmount)
  const [scheduleNow, setScheduleNow] = useState<Date>(() => new Date());
  const [showAllTodaySlots, setShowAllTodaySlots] = useState(false);

  useEffect(() => {
    const interval = setInterval(() => {
      setScheduleNow(new Date());
    }, 60_000);
    return () => clearInterval(interval);
  }, []);

  // Prioritize returned (needs revision) & pending assignments at the top
  const todayTasks = useMemo(() => sortStudentOverviewTasks(assignments, 5), [assignments]);

  // Primary Hero Mission: returned -> pending -> due spaced review -> autonomous exploration
  const priorityAssignment = useMemo(
    () =>
      todayTasks.find(
        (a) => a.submissionStatus === "returned" || a.submissionStatus === "pending",
      ) ?? null,
    [todayTasks],
  );

  // Derive Knowledge Mastery Path nodes from real assignments and enrolled classes
  const masteryPathNodes = useMemo<MasteryPathNode[]>(() => {
    const map = new Map<string, MasteryPathNode>();
    for (const asg of assignments) {
      const courseLabel = pick(asg.courseNameZh, asg.courseNameEn) || pick(asg.titleZh, asg.titleEn);
      if (!courseLabel) continue;
      const existing = map.get(courseLabel);
      const isActionable =
        asg.submissionStatus === "returned" || asg.submissionStatus === "pending";
      if (!existing) {
        map.set(courseLabel, {
          id: asg.courseId || asg.id,
          label: courseLabel,
          status: isActionable ? "in_progress" : "mastered",
        });
      } else if (isActionable) {
        existing.status = "in_progress";
      }
    }
    for (const cls of enrolledClasses) {
      const clsLabel = cls.subject || pick(cls.className, cls.classNameEn);
      if (clsLabel && !map.has(clsLabel)) {
        map.set(clsLabel, {
          id: cls.id,
          label: clsLabel,
          status: "upcoming",
        });
      }
    }
    const order = { mastered: 0, in_progress: 1, upcoming: 2 };
    return Array.from(map.values())
      .sort((a, b) => order[a.status] - order[b.status])
      .slice(0, 4);
  }, [assignments, enrolledClasses, pick]);

  const scheduleAnalysis = useMemo(
    () => analyzeTodaySchedule(timetable, scheduleNow),
    [timetable, scheduleNow],
  );
  const { todayDow, todaySlots, nextUpcomingSlot } = scheduleAnalysis;
  const visibleTodaySlots = showAllTodaySlots ? todaySlots : todaySlots.slice(0, 4);

  const activeWeekDays = WEEK_DAYS.filter(
    (day) => (day !== "Sat" && day !== "Sun") || timetable.some((s) => s.dayOfWeek === day),
  );

  const showColdStartJoinCard = !loadingHub && enrolledClasses.length === 0;

  return (
    <div className="space-y-5">
      {/* Cold-Start Onboarding Card when student has no enrolled classes */}
      {showColdStartJoinCard && (
        <section className="rounded-2xl border border-[var(--role-border)] bg-[var(--role-soft)] p-5 shadow-2xs">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--role-primary)] text-white">
              <KeyRound className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                {t.parent.studentOnboardingTitle}
              </h2>
              <p className="mt-1 text-sm text-[var(--ink-secondary)]">
                {t.parent.studentOnboardingSubtitle}
              </p>
              <form onSubmit={handleJoinClass} className="mt-4 flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                  placeholder={t.student.joinClassPlaceholder}
                  className="flex-1 rounded-xl border border-[var(--role-border)] bg-[var(--surface-input)] px-3.5 py-2.5 font-mono text-sm uppercase text-[var(--ink-primary)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                />
                <button
                  type="submit"
                  disabled={joining || !inviteCode.trim()}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                >
                  <KeyRound className="h-4 w-4" />
                  <span>{joining ? t.student.joiningClass : t.student.joinClassButton}</span>
                </button>
              </form>
              {joinNotice && (
                <p className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--tone-success-ink)]">
                  <CheckCircle2 className="h-4 w-4" />
                  {joinNotice}
                </p>
              )}
              {joinError && (
                <p className="mt-2.5 text-xs font-medium text-[var(--tone-danger-ink)]">
                  {joinError}
                </p>
              )}
            </div>
          </div>
        </section>
      )}

      {/* =====================================================================
       * v3 Hero Mainline Challenge Card (Brilliant / Duolingo / Khan inspired)
       * Matte Forest-Emerald architectural card + local math curve SVG visual
       * =================================================================== */}
      <section
        data-testid="student-hero-challenge"
        className="student-hero-card relative overflow-hidden rounded-2xl p-5 sm:p-6"
      >
        <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
          {/* Left: Dynamic Primary Learning Mission & Tactile CTA */}
          <div className="min-w-0 space-y-3.5 lg:col-span-7">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-300/25 bg-emerald-950/35 px-3 py-1 text-[11px] font-semibold text-emerald-100">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" aria-hidden="true" />
              <span>{t.student.v3HeroEyebrow}</span>
              {priorityAssignment &&
                pick(priorityAssignment.courseNameZh, priorityAssignment.courseNameEn) && (
                  <>
                    <span className="text-emerald-300/60" aria-hidden="true">
                      ·
                    </span>
                    <span className="truncate">
                      {pick(priorityAssignment.courseNameZh, priorityAssignment.courseNameEn)}
                    </span>
                  </>
                )}
            </div>

            {priorityAssignment ? (
              <>
                <h2 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
                  {pick(priorityAssignment.titleZh, priorityAssignment.titleEn)}
                </h2>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs font-medium text-emerald-100/85 tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <Zap className="h-3.5 w-3.5 text-emerald-300" />
                    +120 XP
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5 text-emerald-300" />
                    {t.common.dueDate}: {formatLocalDate(priorityAssignment.dueAt, locale)}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <ClipboardCheck className="h-3.5 w-3.5 text-emerald-300" />
                    {priorityAssignment.submissionStatus === "returned"
                      ? locale === "en"
                        ? "Needs Revision"
                        : "待订正"
                      : priorityAssignment.assignmentType === "quiz"
                        ? t.student.quizBadge
                        : t.student.homeworkBadge}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => onOpenAssignment(priorityAssignment.id)}
                    className="btn-3d-emerald inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-200"
                  >
                    <span>
                      {priorityAssignment.submissionStatus === "returned"
                        ? t.student.v3HeroReviseNowBtn
                        : t.student.v3HeroStartChallengeBtn}
                    </span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onStartTutor({
                        subject: pick(
                          priorityAssignment.courseNameZh,
                          priorityAssignment.courseNameEn,
                        ),
                        assignmentId: priorityAssignment.id,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200/25 bg-emerald-950/35 px-4 py-2.5 text-xs font-semibold text-emerald-50 transition-colors hover:bg-emerald-950/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-200"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-emerald-300" />
                    <span>{t.student.v3HeroAskTutorBtn}</span>
                  </button>
                </div>
              </>
            ) : dueMistakeCount > 0 ? (
              <>
                <h2 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
                  {t.student.v3HeroReviewTitle.replace("{count}", String(dueMistakeCount))}
                </h2>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs font-medium text-emerald-100/85 tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <Zap className="h-3.5 w-3.5 text-emerald-300" />
                    +60 XP
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5 text-emerald-300" />
                    {t.student.v3HeroEstMinutes.replace(
                      "{minutes}",
                      String(Math.min(30, Math.max(5, dueMistakeCount * 3))),
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      onOpenDueMistakes ? onOpenDueMistakes() : onOpenTab("mistakes")
                    }
                    className="btn-3d-emerald inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-200"
                  >
                    <span>{t.student.v3HeroStartReviewBtn}</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onStartTutor({
                        initialPrompt: t.student.socraticQuickPrompt2,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200/25 bg-emerald-950/35 px-4 py-2.5 text-xs font-semibold text-emerald-50 transition-colors hover:bg-emerald-950/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-200"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-emerald-300" />
                    <span>{t.student.v3HeroAskTutorBtn}</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <h2 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
                  {t.student.v3HeroFallbackTitle}
                </h2>
                <p className="max-w-xl text-xs leading-relaxed text-emerald-100/85 sm:text-sm">
                  {t.student.v3HeroFallbackDesc}
                </p>
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => onOpenTab("textbooks")}
                    className="btn-3d-emerald inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-200"
                  >
                    <span>{t.student.v3HeroExploreTextbooksBtn}</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onStartTutor({
                        initialPrompt: t.student.socraticQuickPrompt2,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200/25 bg-emerald-950/35 px-4 py-2.5 text-xs font-semibold text-emerald-50 transition-colors hover:bg-emerald-950/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-200"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-emerald-300" />
                    <span>{t.student.v3HeroAskTutorBtn}</span>
                  </button>
                </div>
              </>
            )}
          </div>

          {/* Right: Matte Mathematical Area-Under-Curve SVG Visual */}
          <div className="hidden sm:block lg:col-span-5">
            <StudentHeroMathVisual />
          </div>
        </div>
      </section>

      {/* =====================================================================
       * v3 3-Column Bento Learning Lab
       * 1. Smart Mistake Review  2. Courses & Assignments  3. Mastery Path
       * =================================================================== */}
      <div
        data-testid="student-bento-lab"
        className="grid grid-cols-1 gap-4 lg:grid-cols-3"
      >
        {/* Bento Card 1: Smart Mistake Review (Memory Curve Ring + Flashcard Preview) */}
        <section className="student-bento-card flex flex-col justify-between rounded-2xl p-5">
          <div>
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="inline-flex items-center rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--tone-success-ink)]">
                  {t.student.v3BentoMemoryTag}
                </span>
                <h2 className="mt-2 text-base font-bold tracking-tight text-[var(--ink-primary)]">
                  {t.student.v3BentoMemoryTitle}
                </h2>
              </div>
              <StudentMasteryRingSvg
                percent={memoryRetentionPercent}
                label={`${t.student.v3BentoMemoryTag} ${memoryRetentionPercent}%`}
              />
            </div>

            <div className="mt-4">
              {dueMistakeCount > 0 ? (
                <div
                  data-testid="student-fsrs-due-banner"
                  className="rounded-xl border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--ink-primary)] tabular-nums">
                      {t.student.v3BentoMemoryDueLine.replace(
                        "{count}",
                        String(dueMistakeCount),
                      )}
                    </span>
                    <span className="rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--role-soft-ink)] tabular-nums">
                      {masteredMistakeCount}/{totalMistakeCount}
                    </span>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {locale === "en"
                      ? "Reviewing right before forgetting maximizes long-term retention."
                      : "在遗忘临界点完成 4 级自评复习，可显著提升长期记忆保持率。"}
                  </p>
                </div>
              ) : (
                <EmptyState
                  illustration="mistakes"
                  title={t.student.v3BentoMemoryAllClearTitle}
                  description={t.student.v3BentoMemoryAllClearDesc}
                  compact
                />
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() =>
              onOpenDueMistakes ? onOpenDueMistakes() : onOpenTab("mistakes")
            }
            className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <span>
              {dueMistakeCount > 0
                ? t.student.v3BentoMemoryCta
                : t.student.v3BentoMemoryExploreCta}
            </span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </section>

        {/* Bento Card 2: My Courses & Pending Assignments */}
        <section className="student-bento-card flex flex-col justify-between rounded-2xl p-5">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="inline-flex items-center rounded-full border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--tone-info-ink)]">
                  {t.student.v3BentoCoursesTag}
                </span>
                <h2 className="mt-2 text-base font-bold tracking-tight text-[var(--ink-primary)]">
                  {t.student.v3BentoCoursesTitle}
                </h2>
              </div>
              <span className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ink-secondary)] tabular-nums">
                {todayTasks.length}
              </span>
            </div>

            <div className="mt-4">
              {loadingHub && !hub ? (
                <CardListSkeleton count={2} />
              ) : todayTasks.length === 0 ? (
                <EmptyState
                  illustration="assignments"
                  title={t.student.todayTasksEmpty}
                  compact
                />
              ) : (
                <ContentFadeIn className="space-y-2.5">
                  {todayTasks.slice(0, 3).map((asg) => {
                    const isReturned = asg.submissionStatus === "returned";
                    const isPending = asg.submissionStatus === "pending";
                    const statusBadge = isReturned
                      ? {
                          label: locale === "en" ? "Needs Revision" : "待订正",
                          cls: "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]",
                        }
                      : asg.submissionStatus === "graded"
                        ? {
                            label: t.common.submissionGraded,
                            cls: "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]",
                          }
                        : asg.submissionStatus === "submitted"
                          ? {
                              label: t.common.submissionSubmitted,
                              cls: "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]",
                            }
                          : asg.submissionStatus === "late"
                            ? {
                                label: t.common.submissionLate,
                                cls: "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]",
                              }
                            : {
                                label: t.common.submissionPending,
                                cls: "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
                              };

                    return (
                      <article
                        key={asg.id}
                        onClick={() => onOpenAssignment(asg.id)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onOpenAssignment(asg.id);
                          }
                        }}
                        className="group cursor-pointer rounded-xl border border-[var(--surface-border)] bg-[var(--student-soft-card)] p-3 transition-colors hover:border-[var(--role-border)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-start gap-2.5">
                            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
                              <Layers className="h-3.5 w-3.5" />
                            </span>
                            <div className="min-w-0">
                              <h3 className="truncate text-xs font-bold text-[var(--ink-primary)] group-hover:text-[var(--role-soft-ink)]">
                                {pick(asg.titleZh, asg.titleEn)}
                              </h3>
                              <p className="mt-0.5 truncate text-[11px] text-[var(--ink-muted)] tabular-nums">
                                {pick(asg.courseNameZh, asg.courseNameEn)} ·{" "}
                                {formatLocalDate(asg.dueAt, locale)}
                              </p>
                            </div>
                          </div>
                          <span
                            className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadge.cls}`}
                          >
                            {statusBadge.label}
                          </span>
                        </div>

                        {isReturned && asg.returnReason && (
                          <p className="mt-2 line-clamp-1 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-1 text-[11px] text-[var(--tone-danger-ink)]">
                            {asg.returnReason}
                          </p>
                        )}

                        {!isPending && !isReturned && typeof asg.score === "number" && (
                          <div className="mt-2 flex items-center gap-2">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-border)]">
                              <div
                                className="h-full rounded-full bg-[var(--role-primary)]"
                                style={{
                                  width: `${Math.min(100, Math.round((asg.score / Math.max(1, asg.maxScore)) * 100))}%`,
                                }}
                              />
                            </div>
                            <span className="text-[11px] font-semibold text-[var(--role-soft-ink)] tabular-nums">
                              {asg.score}/{asg.maxScore}
                            </span>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </ContentFadeIn>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => onOpenTab("homework")}
            className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2.5 text-xs font-semibold text-[var(--ink-primary)] transition-colors hover:border-[var(--role-border)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <span>{t.student.v3BentoCoursesCta}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </section>

        {/* Bento Card 3: Knowledge Mastery Path */}
        <section className="student-bento-card flex flex-col justify-between rounded-2xl p-5">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="inline-flex items-center rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--tone-warning-ink)]">
                  {t.student.v3BentoMasteryTag}
                </span>
                <h2 className="mt-2 text-base font-bold tracking-tight text-[var(--ink-primary)]">
                  {t.student.v3BentoMasteryTitle}
                </h2>
              </div>
              <TrendingUp className="h-5 w-5 text-[var(--role-primary)]" />
            </div>

            <div className="mt-4">
              {masteryPathNodes.length === 0 ? (
                <EmptyState
                  illustration="ai"
                  title={t.student.v3BentoMasteryEmptyTitle}
                  description={t.student.v3BentoMasteryEmptyDesc}
                  compact
                />
              ) : (
                <ul className="space-y-2">
                  {masteryPathNodes.map((node) => {
                    const isMastered = node.status === "mastered";
                    const isInProgress = node.status === "in_progress";
                    return (
                      <li
                        key={node.id}
                        className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-xs ${
                          isMastered
                            ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                            : isInProgress
                              ? "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]"
                              : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {isMastered ? (
                            <CheckCircle2 className="h-4 w-4 shrink-0" />
                          ) : isInProgress ? (
                            <PlayCircle className="h-4 w-4 shrink-0" />
                          ) : (
                            <BookOpen className="h-4 w-4 shrink-0 opacity-75" />
                          )}
                          <span className="truncate font-semibold">{node.label}</span>
                        </div>
                        <span className="shrink-0 text-[11px] font-semibold">
                          {isMastered
                            ? t.student.v3BentoMasteryMastered
                            : isInProgress
                              ? t.student.v3BentoMasteryInProgress
                              : t.student.v3BentoMasteryUpcoming}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => onOpenTab("progress")}
            className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2.5 text-xs font-semibold text-[var(--ink-primary)] transition-colors hover:border-[var(--role-border)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <span>{t.student.v3BentoMasteryCta}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </section>
      </div>

      {/* =====================================================================
       * AI Socratic Tutor Direct Companion Strip
       * =================================================================== */}
      <section
        data-testid="student-socratic-banner"
        className="flex flex-col justify-between gap-4 rounded-2xl border border-[var(--role-border)] bg-[var(--surface-card)] p-4 shadow-2xs sm:flex-row sm:items-center sm:px-5"
      >
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--role-primary)] text-white">
            <Sparkles className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">
              {t.student.v3SocraticBannerTitle}
            </h2>
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
              {t.student.v3SocraticBannerDesc}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              onStartTutor({
                subject: todayTasks[0]
                  ? pick(todayTasks[0].courseNameZh, todayTasks[0].courseNameEn)
                  : undefined,
                assignmentId: todayTasks[0]?.id,
                initialPrompt: t.student.socraticQuickPrompt1,
              })
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-2 text-xs font-semibold text-[var(--role-soft-ink)] transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <span>{t.student.socraticQuickPrompt1}</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onStartTutor({
                initialPrompt: t.student.socraticQuickPrompt2,
              })
            }
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <span>{t.student.v3SocraticBannerCta}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </section>

      {/* =====================================================================
       * Row 2: Today's Schedule & Class Notices (Balanced 2-Column Matte Grid)
       * =================================================================== */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Today's Compact Schedule */}
        <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs lg:col-span-7">
          <div className="mb-3.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-[var(--role-primary)]" />
              <h2 className="text-sm font-bold text-[var(--ink-primary)]">
                {t.student.todayScheduleAndAiTitle}
              </h2>
            </div>
            {todaySlots.length > 0 && (
              <span className="text-[11px] font-medium text-[var(--ink-muted)] tabular-nums">
                {locale === "en" ? `${todaySlots.length} classes` : `共 ${todaySlots.length} 节`}
              </span>
            )}
          </div>

          {visibleTodaySlots.length === 0 ? (
            <div className="space-y-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-4 py-3 text-xs text-[var(--ink-secondary)]">
              <p className="font-semibold text-[var(--ink-primary)]">
                {locale === "en" ? "No classes scheduled today" : "今日无排课"}
              </p>
              <p>{t.student.todayScheduleEmpty}</p>
              {nextUpcomingSlot && (
                <p className="rounded-lg border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3 py-1.5 text-[11px] text-[var(--tone-success-ink)]">
                  <span className="font-semibold">
                    {locale === "en" ? "Next class: " : "下一次有课："}
                  </span>
                  {dayLabel[nextUpcomingSlot.dayOfWeek]} {nextUpcomingSlot.slot.startTime}{" "}
                  {nextUpcomingSlot.slot.subject}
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
                  return (
                    <li
                      key={slot.id}
                      className={`flex items-start justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                        status === "in_progress"
                          ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                          : status === "ended"
                            ? "border-transparent bg-[var(--surface-muted)] text-[var(--ink-muted)]"
                            : "border-[var(--surface-border)] bg-[var(--surface-elevated)] text-[var(--ink-primary)]"
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span
                            className={`font-mono text-[11px] font-semibold tabular-nums ${
                              status === "ended"
                                ? "line-through text-[var(--ink-muted)]"
                                : status === "in_progress"
                                  ? "text-[var(--tone-success-ink)]"
                                  : "text-[var(--ink-secondary)]"
                            }`}
                          >
                            {slot.startTime}–{slot.endTime}
                          </span>
                          {slot.room && (
                            <span className="text-[11px] text-[var(--ink-muted)]">
                              · {slot.room}
                            </span>
                          )}
                        </div>
                        <p
                          className={`break-words text-xs font-semibold leading-snug ${
                            status === "ended" ? "line-through text-[var(--ink-muted)]" : ""
                          }`}
                        >
                          {slot.subject}
                        </p>
                      </div>
                      <span
                        className={`mt-0.5 shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                          status === "in_progress"
                            ? "bg-[var(--role-primary)] text-white"
                            : status === "ended"
                              ? "bg-[var(--surface-card)] text-[var(--ink-muted)]"
                              : countdownText
                                ? "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                                : "text-[var(--ink-muted)]"
                        }`}
                      >
                        {status === "in_progress"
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
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-center text-xs font-semibold text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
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
        </section>

        {/* Class Latest Notices */}
        <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs lg:col-span-5">
          <div className="mb-3.5 flex items-center gap-2">
            <Megaphone className="h-4 w-4 text-[var(--tone-warning-ink)]" />
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">
              {t.student.recentNoticesTitle}
            </h2>
          </div>
          {announcements.length === 0 ? (
            <EmptyState illustration="notifications" title={t.common.noData} compact />
          ) : (
            <div className="space-y-2.5">
              {announcements.slice(0, 3).map((ann) => (
                <article
                  key={ann.id}
                  className={`rounded-xl border p-3.5 ${
                    ann.isPinned
                      ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]"
                      : "border-[var(--surface-border)] bg-[var(--student-soft-card)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-xs font-bold leading-snug text-[var(--ink-primary)]">
                      {pick(ann.titleZh, ann.titleEn)}
                    </h3>
                    <div className="flex shrink-0 items-center gap-1">
                      {ann.isPinned && (
                        <span className="inline-flex items-center gap-0.5 rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-warning-ink)]">
                          <Pin className="h-2.5 w-2.5" />
                          {t.teacher.annPinnedBadge}
                        </span>
                      )}
                      {ann.priority !== "normal" && (
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            ann.priority === "urgent"
                              ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                              : "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                          }`}
                        >
                          {ann.priority === "urgent"
                            ? t.common.priorityUrgent
                            : t.common.priorityImportant}
                        </span>
                      )}
                    </div>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {pick(ann.bodyZh, ann.bodyEn)}
                  </p>
                  <p className="mt-2 text-[11px] text-[var(--ink-muted)] tabular-nums">
                    {pick(ann.authorName, ann.authorNameEn)} ·{" "}
                    {formatLocalDate(ann.publishedAt, locale)}
                  </p>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Row 3: Weekly Class Timetable */}
      <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
        <div className="mb-4 flex items-center gap-2">
          <Calendar className="h-5 w-5 text-[var(--role-primary)]" />
          <h2 className="text-base font-bold text-[var(--ink-primary)]">
            {t.student.weeklyTimetableTitle}
          </h2>
        </div>

        {timetable.length === 0 ? (
          <EmptyState illustration="schedule" title={t.student.weeklyTimetableEmpty} compact />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {activeWeekDays.map((day) => {
              const slots = timetable.filter((s) => s.dayOfWeek === day);
              const isTodayColumn = day === todayDow;
              return (
                <div
                  key={day}
                  className={`rounded-xl border p-3 ${
                    isTodayColumn
                      ? "border-[var(--role-border)] bg-[var(--role-soft)]"
                      : "border-[var(--surface-border)] bg-[var(--student-soft-card)]"
                  }`}
                >
                  <div className="mb-2.5 flex items-center justify-between border-b border-[var(--surface-border)] pb-1.5">
                    <p
                      className={`text-xs font-bold ${
                        isTodayColumn ? "text-[var(--role-soft-ink)]" : "text-[var(--ink-primary)]"
                      }`}
                    >
                      {dayLabel[day]}
                    </p>
                    {isTodayColumn && (
                      <span className="rounded-full bg-[var(--role-primary)] px-2 py-0.5 text-[10px] font-semibold text-white">
                        {locale === "en" ? "Today" : "今天"}
                      </span>
                    )}
                  </div>
                  {slots.length === 0 ? (
                    <p className="text-xs text-[var(--ink-muted)]">—</p>
                  ) : (
                    <div className="space-y-2">
                      {slots.map((slot) => (
                        <div
                          key={slot.id}
                          className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-2.5 shadow-2xs"
                        >
                          <p className="text-[11px] font-semibold text-[var(--role-soft-ink)] tabular-nums">
                            {slot.startTime}–{slot.endTime}
                            {slot.periodLabel ? ` · ${slot.periodLabel}` : ""}
                          </p>
                          <p className="mt-0.5 text-xs font-semibold text-[var(--ink-primary)]">
                            {slot.subject}
                          </p>
                          <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                            {slot.room ? `${t.common.roomLabel} ${slot.room}` : ""}
                            {slot.room && slot.note ? " · " : ""}
                            {slot.note}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Row 4: Class Materials / Lesson Resources */}
      <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
        <div className="mb-4 flex items-center gap-2">
          <BookOpen className="h-5 w-5 text-[var(--role-primary)]" />
          <h2 className="text-base font-bold text-[var(--ink-primary)]">
            {t.student.classMaterialsTitle}
          </h2>
        </div>

        {materials.length === 0 && r2Materials.length === 0 ? (
          <EmptyState illustration="assignments" title={t.student.classMaterialsEmpty} compact />
        ) : (
          <div className="space-y-4">
            {materials.map((lp) => (
              <div
                key={lp.id}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--student-soft-card)] p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <span className="rounded-md border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--role-soft-ink)]">
                      {lp.subject}
                    </span>
                    <h3 className="mt-1.5 text-sm font-bold text-[var(--ink-primary)]">
                      {lp.topic}
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                      {pick(lp.className, lp.classNameEn)} · {t.common.teacherLabel}:{" "}
                      {pick(lp.teacherName, lp.teacherNameEn)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onStartTutor({ subject: lp.subject })}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] transition-colors hover:bg-[var(--role-soft)]"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {t.student.askTutorBtn}
                  </button>
                </div>

                {lp.keyPoints.length > 0 && (
                  <div className="mt-3">
                    <p className="text-xs font-semibold text-[var(--ink-primary)]">
                      {t.student.keyPointsLabel}
                    </p>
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
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)]"
                        >
                          <Download className="h-3.5 w-3.5 text-[var(--role-primary)]" />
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
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 text-xs transition-colors hover:border-[var(--role-border)] hover:bg-[var(--surface-hover)]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <FileText className="h-4 w-4 shrink-0 text-[var(--role-primary)]" />
                      <span className="truncate font-medium text-[var(--ink-primary)]">
                        {file.filename}
                      </span>
                    </div>
                    <Download className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                  </a>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Row 5: Collapsible Administrative Section (Join Class + Parent Link Code) */}
      <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xs">
        <button
          type="button"
          onClick={() => setAdminExpanded((prev) => !prev)}
          aria-expanded={adminExpanded}
          className="flex w-full items-center justify-between gap-3 rounded-2xl px-5 py-4 text-left transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]">
              <Settings2 className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[var(--ink-primary)]">
                {t.student.adminToolsTitle}
              </h2>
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
          <div className="grid gap-5 border-t border-[var(--surface-border)] p-5 lg:grid-cols-2">
            {/* Enrolled Classes & Join Class */}
            <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--student-soft-card)] p-4">
              <div className="mb-3 flex items-center gap-2">
                <Users className="h-4 w-4 text-[var(--role-primary)]" />
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                  {t.student.myClassesTitle}
                </h3>
              </div>

              {!showColdStartJoinCard && (
                <>
                  <form onSubmit={handleJoinClass} className="mb-3 flex gap-2">
                    <input
                      type="text"
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                      placeholder={t.student.joinClassPlaceholder}
                      className="flex-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3.5 py-2 font-mono text-xs uppercase text-[var(--ink-primary)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
                    />
                    <button
                      type="submit"
                      disabled={joining || !inviteCode.trim()}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>{joining ? t.student.joiningClass : t.student.joinClassButton}</span>
                    </button>
                  </form>

                  {joinNotice && (
                    <p className="mb-3 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--tone-success-ink)]">
                      <CheckCircle2 className="h-4 w-4" />
                      {joinNotice}
                    </p>
                  )}
                  {joinError && (
                    <p className="mb-3 text-xs font-medium text-[var(--tone-danger-ink)]">
                      {joinError}
                    </p>
                  )}
                </>
              )}

              {enrolledClasses.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)]">{t.student.noEnrolledClasses}</p>
              ) : (
                <div className="space-y-2">
                  {enrolledClasses.map((cls) => (
                    <div
                      key={cls.id}
                      className="flex items-center justify-between rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3"
                    >
                      <div>
                        <p className="text-xs font-semibold text-[var(--ink-primary)]">
                          {pick(cls.className, cls.classNameEn)}
                        </p>
                        <p className="text-[11px] text-[var(--ink-muted)]">
                          {t.stages[cls.stage]} · {formatGradeLevel(cls.gradeLevel, locale)} ·{" "}
                          {cls.academicYear}
                        </p>
                      </div>
                      <span className="text-xs font-medium text-[var(--role-soft-ink)] tabular-nums">
                        {cls.studentCount} {t.common.studentsUnit}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Parent Link Code */}
            <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--student-soft-card)] p-4">
              <div className="mb-2 flex items-center gap-2">
                <Link2 className="h-4 w-4 text-[var(--role-primary)]" />
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                  {t.student.parentLinkTitle}
                </h3>
              </div>
              <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
                {t.student.parentLinkSubtitle}
              </p>

              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={generatingLink}
                  onClick={() => void handleGenerateParentLinkCode()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  <span>
                    {generatingLink ? t.student.generatingLinkCode : t.student.generateLinkCode}
                  </span>
                </button>
              </div>

              {linkError && (
                <p className="mt-2.5 text-xs font-medium text-[var(--tone-danger-ink)]">
                  {linkError}
                </p>
              )}

              {displayedLinkCode && (
                <div className="mt-3 flex items-center justify-between rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-4 py-3">
                  <div>
                    <p className="text-[11px] font-medium text-[var(--role-soft-ink)]">
                      {t.student.activeLinkCodeLabel}
                    </p>
                    <code className="mt-0.5 block font-mono text-base font-bold tracking-wider text-[var(--ink-primary)] tabular-nums">
                      {displayedLinkCode}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy(displayedLinkCode)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-medium text-[var(--role-soft-ink)] transition-colors hover:bg-[var(--surface-hover)]"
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
