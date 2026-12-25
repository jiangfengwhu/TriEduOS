import { CheckCircle2, Flame, Link2, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AgentFocusedEntity,
  ClientAISettings,
  StudentHubResponse,
  WorkspaceDashboardResponse,
} from "../../shared/types";
import { useOptionalGlobalAgent } from "../agent/GlobalAgentProvider";
import { useAgentContextBridge } from "../agent/useAgentContextBridge";
import { MistakeNotebookPanel } from "../components/student/MistakeNotebookPanel";
import {
  SocraticTutorPanel,
  type TutorLaunchContext,
} from "../components/student/SocraticTutorPanel";
import { StudentAssignmentsPanel } from "../components/student/StudentAssignmentsPanel";
import { StudentOverviewPanel } from "../components/student/StudentOverviewPanel";
import { StudentProgressPanel } from "../components/student/StudentProgressPanel";
import { TextbookLibraryPanel } from "../components/textbooks/TextbookLibraryPanel";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { InlineErrorAlert } from "../components/ui/InlineErrorAlert";
import { useI18n } from "../i18n/context";
import { fetchStudentHub, joinClassByCode } from "../lib/api";
import { getLocalizedErrorMessage } from "../lib/errors";
import { isAbortError } from "../lib/useAsyncResource";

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
  const agent = useOptionalGlobalAgent();
  const [hub, setHub] = useState<StudentHubResponse | null>(null);
  const [loadingHub, setLoadingHub] = useState<boolean>(true);
  const [hubError, setHubError] = useState<string | null>(null);
  const [tutorLaunchContext, setTutorLaunchContext] = useState<TutorLaunchContext | null>(null);
  const [targetAssignmentId, setTargetAssignmentId] = useState<string | null>(null);
  const [targetTextbookSelection, setTargetTextbookSelection] = useState<{
    textbookId?: string | null;
    subjectCode?: string | null;
  } | null>(null);
  const [joinCodeInput, setJoinCodeInput] = useState<string>(pendingJoinCode ?? "");
  const [joiningByLink, setJoiningByLink] = useState(false);
  const [joinLinkNotice, setJoinLinkNotice] = useState<string | null>(null);
  const [joinLinkError, setJoinLinkError] = useState<string | null>(null);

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
    async (signal?: AbortSignal) => {
      setLoadingHub(true);
      setHubError(null);
      try {
        const data = await fetchStudentHub(signal);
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
    [t],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadHub(controller.signal);
    return () => controller.abort();
  }, [loadHub, dashboard.currentUser.id]);

  async function handleRefreshAll() {
    await Promise.all([onRefresh(), loadHub()]);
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

  const assignments = useMemo(() => hub?.assignments ?? [], [hub]);

  const studentAgentContext = useMemo(() => {
    const entities: AgentFocusedEntity[] = [];
    const focusedAsg =
      (targetAssignmentId ? assignments.find((a) => a.id === targetAssignmentId) : undefined) ??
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
      summary: `当前待完成作业 ${assignments.filter((a) => a.submissionStatus === "pending").length} 项`,
    };
  }, [assignments, pick, targetAssignmentId]);

  useAgentContextBridge("student-workspace", studentAgentContext);
  const pendingCount = hub
    ? assignments.filter((a) => a.submissionStatus === "pending").length
    : dashboard.stats.secondaryCount;
  const completedCount = hub
    ? assignments.filter((a) => a.submissionStatus !== "pending").length
    : dashboard.stats.quaternaryCount;

  // Derive motivational metrics from existing hub + dashboard data (no destructive schema needed)
  const motivational = useMemo(() => {
    const totalGoal = Math.max(1, Math.min(5, assignments.length || 3));
    const doneGoal = Math.min(totalGoal, completedCount);
    const ratio = totalGoal > 0 ? doneGoal / totalGoal : 0;

    // Derive active study days from attendance & submissions with warm baseline >= 1
    const activeDates = new Set<string>();
    for (const att of dashboard.attendance ?? []) {
      if (att.status === "present" || att.status === "late") {
        activeDates.add(att.recordDate.slice(0, 10));
      }
    }
    for (const asg of assignments) {
      if (asg.submittedAt) {
        activeDates.add(asg.submittedAt.slice(0, 10));
      }
    }
    const streakDays = Math.max(1, activeDates.size + (completedCount > 0 ? 1 : 0));

    // Derive up to 2 lightweight achievement badges
    const badges: string[] = [];
    const topGraded = assignments
      .filter((a) => typeof a.score === "number" && a.maxScore > 0)
      .sort((a, b) => (b.score ?? 0) / b.maxScore - (a.score ?? 0) / a.maxScore)[0];
    if (topGraded) {
      const subjectName = pick(topGraded.courseNameZh, topGraded.courseNameEn)
        .replace(/（.*?）|\(.*?\)/g, "")
        .slice(0, 6);
      if (subjectName) {
        badges.push(t.student.badgeTopSubject.replace("{subject}", subjectName));
      }
    }
    badges.push(t.student.badgeConsistent);

    return { totalGoal, doneGoal, ratio, streakDays, badges: badges.slice(0, 2) };
  }, [assignments, completedCount, dashboard.attendance, pick, t.student.badgeConsistent, t.student.badgeTopSubject]);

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
  const ringOffset = ringCircumference * (1 - motivational.ratio);

  const subTabTitle: Record<string, string> = {
    textbooks: t.nav.student.textbooks,
    homework: t.nav.student.homework,
    mistakes: t.nav.student.mistakes,
    "ai-tutor": t.nav.student.aiTutor,
    progress: t.nav.student.progress,
  };

  return (
    <div className="space-y-5">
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
                  className="w-36 rounded-xl border border-emerald-300 bg-white px-3 py-1.5 font-mono text-xs font-bold text-emerald-900"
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

      {/* Compact Motivational Header (Overview only) vs Lightweight Sub-Page Header */}
      {isOverview ? (
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--student-soft-border)] bg-white px-5 py-4 shadow-2xs sm:px-6">
          {/* Left: Personalized Warm Greeting + Streak & Mastery Badges */}
          <div className="space-y-2.5">
            <h1 className="text-lg font-bold tracking-tight text-slate-900 sm:text-xl">
              {greetingPrefix}
              {locale === "en" ? ", " : "，"}
              {studentDisplayName} · {t.student.greetingEncourage}
            </h1>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800 tabular-nums">
                <Flame className="h-3.5 w-3.5 text-amber-600" />
                {t.student.streakLabel.replace("{days}", String(motivational.streakDays))}
              </span>
              {motivational.badges.map((badge, idx) => (
                <span
                  key={badge}
                  className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ${
                    idx === 0
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-slate-100 text-slate-700"
                  }`}
                >
                  {badge}
                </span>
              ))}
            </div>
          </div>

          {/* Right: Daily Goal Ring + Compact Tabular Metrics */}
          <div className="flex flex-wrap items-center gap-5 sm:gap-6">
            <div className="flex items-center gap-3">
              <div className="relative flex h-12 w-12 items-center justify-center">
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
                    stroke="var(--role-primary)"
                    strokeWidth="4.5"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringOffset}
                    className="transition-all duration-300"
                  />
                </svg>
                <span className="absolute text-xs font-bold text-emerald-700 tabular-nums">
                  {motivational.doneGoal}/{motivational.totalGoal}
                </span>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">{t.student.dailyGoalLabel}</p>
                <p className="text-sm font-bold text-slate-900 tabular-nums">
                  {t.student.dailyGoalCompleted
                    .replace("{done}", String(motivational.doneGoal))
                    .replace("{total}", String(motivational.totalGoal))}
                </p>
              </div>
            </div>

            <div className="hidden h-8 w-px bg-[var(--student-soft-border)] sm:block" />

            <div className="flex items-center gap-5">
              <div>
                <p className="text-xs text-slate-500">{t.student.statCourses}</p>
                <p className="text-lg font-bold text-slate-900 tabular-nums">
                  {dashboard.stats.primaryCount}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">{t.student.statAvgScore}</p>
                <p className="text-lg font-bold text-emerald-700 tabular-nums">
                  {dashboard.stats.tertiaryValue}
                </p>
              </div>
            </div>
          </div>
        </section>
      ) : (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--student-soft-border)] bg-white px-5 py-3 shadow-2xs">
          <div className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
              <Sparkles className="h-4 w-4" />
            </span>
            <h1 className="text-sm font-bold tracking-tight text-slate-900 sm:text-base">
              {subTabTitle[activeTab] ?? t.student.welcomeTitle}
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium tabular-nums">
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-amber-800">
              {t.student.statPendingHomework}: {pendingCount}
            </span>
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-emerald-700">
              {t.student.statAvgScore}: {dashboard.stats.tertiaryValue}
            </span>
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

      <ErrorBoundary key={activeTab} onReset={() => void handleRefreshAll()}>
      {activeTab === "overview" && (
        <StudentOverviewPanel
          dashboard={dashboard}
          hub={hub}
          loadingHub={loadingHub}
          onRefresh={handleRefreshAll}
          onOpenTab={(tab) => onChangeTab?.(tab)}
          onOpenAssignment={handleOpenAssignment}
          onStartTutor={handleStartTutor}
        />
      )}

      {activeTab === "textbooks" && (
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
      )}

      {activeTab === "homework" && (
        <StudentAssignmentsPanel
          currentUserId={dashboard.currentUser.id}
          assignments={assignments}
          loading={loadingHub}
          initialAssignmentId={targetAssignmentId}
          onConsumeInitialAssignment={() => setTargetAssignmentId(null)}
          onRefresh={handleRefreshAll}
          onStartTutor={handleStartTutor}
        />
      )}

      {activeTab === "mistakes" && (
        <MistakeNotebookPanel
          assignments={assignments}
          aiSettings={aiSettings}
          onRefresh={handleRefreshAll}
          onStartTutor={handleStartTutor}
        />
      )}

      {activeTab === "ai-tutor" && (
        <SocraticTutorPanel
          courses={dashboard.courses}
          assignments={assignments}
          aiSettings={aiSettings}
          launchContext={tutorLaunchContext}
          onConsumeLaunchContext={() => setTutorLaunchContext(null)}
          initialSessionId={agent?.sharedTutorSessionId}
          onSessionChange={agent?.setSharedTutorSessionId}
        />
      )}

      {activeTab === "progress" && (
        <StudentProgressPanel
          onOpenTextbookChapter={({ textbookId, subjectCode }) => {
            setTargetTextbookSelection({ textbookId, subjectCode });
            onChangeTab?.("textbooks");
          }}
          onStartTutor={handleStartTutor}
        />
      )}
      </ErrorBoundary>
    </div>
  );
}
