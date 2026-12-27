import { useMemo } from "react";
import {
  ArrowRight,
  Bell,
  BookMarked,
  CalendarDays,
  Heart,
  NotebookPen,
  Sparkles,
  Target,
} from "lucide-react";
import type {
  StudentEncouragementsResponse,
  StudentHubResponse,
  WorkspaceDashboardResponse,
} from "@shared/types";
import { InlineContextualAgentBar } from "@/features/agent/InlineContextualAgentBar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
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
import {
  ENCOURAGEMENT_HIGHLIGHT_DURATION_MS,
  handleStudentAgentCardAction,
  masteryBandLabel,
  resolveEncouragementFocusTarget,
  shouldRefreshOnStudentActionUpdate,
  type EncouragementFocusResolution,
  type StudentNotificationFocus,
  type StudentTabId,
  type TutorLaunchContext,
} from "./shared";

export {
  ENCOURAGEMENT_HIGHLIGHT_DURATION_MS,
  resolveEncouragementFocusTarget,
  type EncouragementFocusResolution,
  type StudentNotificationFocus,
};

export interface StudentOverviewViewProps {
  workspace: WorkspaceDashboardResponse | null;
  hub: StudentHubResponse | null;
  encouragements: StudentEncouragementsResponse | null;
  onNavigateTab: (tab: StudentTabId) => void;
  onOpenAssignment: (assignmentId: string) => void;
  onOpenMistakeReview: () => void;
  onOpenKnowledgeMastery?: () => void;
  onLaunchTutor: (ctx?: TutorLaunchContext) => void;
  onRefreshHub?: () => void;
}

const WEEKDAY_KEYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAY_LABELS: Record<string, string> = {
  Mon: "周一",
  Tue: "周二",
  Wed: "周三",
  Thu: "周四",
  Fri: "周五",
  Sat: "周六",
  Sun: "周日",
};

export function StudentOverviewView({
  workspace,
  hub,
  encouragements,
  onNavigateTab,
  onOpenAssignment,
  onOpenMistakeReview,
  onOpenKnowledgeMastery,
  onLaunchTutor,
  onRefreshHub,
}: StudentOverviewViewProps) {
  const studentName = workspace?.currentUser.displayName ?? "同学";
  const schoolName = workspace?.school.name ?? "三元示范学校";
  const className =
    hub?.enrolledClasses?.[0]?.className ?? workspace?.currentUser.className ?? "我的学习班级";

  const hubAssignments = useMemo(() => hub?.assignments ?? [], [hub?.assignments]);
  const fallbackAssignments = useMemo(() => workspace?.assignments ?? [], [workspace?.assignments]);

  const pendingAssignments = useMemo(() => {
    if (hubAssignments.length > 0) {
      return hubAssignments.filter(
        (a) => a.submissionStatus === "pending" || a.submissionStatus === "returned",
      );
    }
    return fallbackAssignments;
  }, [fallbackAssignments, hubAssignments]);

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

  const todayKey = WEEKDAY_KEYS[new Date().getDay()] ?? "Mon";
  const todaySlots = useMemo(() => {
    const slots = hub?.timetable ?? [];
    const matched = slots.filter((s) => s.dayOfWeek === todayKey);
    return (matched.length > 0 ? matched : slots.slice(0, 4)).sort((a, b) =>
      a.startTime.localeCompare(b.startTime),
    );
  }, [hub?.timetable, todayKey]);

  const allAnnouncements = useMemo(
    () => (hub?.announcements?.length ? hub.announcements : workspace?.announcements ?? []),
    [hub?.announcements, workspace?.announcements],
  );
  const unreadAnnouncementsCount = useMemo(
    () => allAnnouncements.filter((a) => !a.acknowledgedByMe).length,
    [allAnnouncements],
  );
  const latestAnnouncement = allAnnouncements[0] ?? null;

  const totalHighlightsCount = encouragements?.highlights?.length ?? 0;
  const totalEncouragementsCount =
    encouragements?.totalEncouragementCount ?? encouragements?.recentEncouragements?.length ?? 0;
  const weeklyPraiseCount = encouragements?.weeklyPraiseCount ?? 0;

  const dailyGoal = hub?.dailyActivity?.dailyGoal;
  const dailyGoalPercent =
    dailyGoal && dailyGoal.total > 0
      ? Math.min(100, Math.round((dailyGoal.completed / dailyGoal.total) * 100))
      : 0;

  return (
    <div className="flex flex-col gap-6" data-student-view="overview">
      {/* 1. 顶部横线活页欢迎纸眉 */}
      <Paper
        stock="paper"
        rules="ruled"
        fastener="clip"
        seed="student-overview-header"
        className="p-6 sm:p-7"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              <span>{schoolName}</span>
              <span>·</span>
              <span>{className}</span>
              {hub?.dailyActivity?.streakDays ? (
                <Badge variant="secondary">
                  连续自习 {hub.dailyActivity.streakDays} 天
                </Badge>
              ) : null}
            </div>
            <h1 className="font-hand text-2xl font-bold text-ink sm:text-3xl">
              {studentName}，翻开今天的活页本吧
            </h1>
            <p className="max-w-2xl text-sm leading-relaxed text-ink-soft">
              先清点今天的待办便签，再专心完成一份活页作业或翻转几道错题卡片，学习节奏由你掌握。
            </p>
          </div>

          <div className="flex items-center gap-3">
            <Seal
              variant="scallop"
              text="STUDY"
              tone="marker"
              size={58}
              seed="student-desk-seal"
            />
            <Stamp
              text="FOCUS"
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
            <Separator className="my-5" />
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-ink-muted">
                  <span className="font-bold text-ink">今日自习小目标</span>
                  <span>
                    已完成 {dailyGoal.completed} / {dailyGoal.total} 项（{dailyGoalPercent}%）
                  </span>
                </div>
                <Progress value={dailyGoalPercent} />
              </div>
              <div className="flex items-center gap-2 text-xs text-ink-muted">
                <span>今日正字打卡</span>
                <Tally
                  count={Math.max(1, dailyGoal.completed)}
                  size="sm"
                  tone="blue"
                  seed="student-daily-tally"
                />
              </div>
            </div>
          </>
        ) : null}
      </Paper>

      {/* 2. 今日待办便签软木板 */}
      <Paper stock="kraft" seed="student-todo-corkboard" className="p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-hand text-xl font-bold text-ink">今日待办便签板</h2>
            <p className="text-xs text-ink-muted">
              三件事按轻重缓急贴好，点开便签即可进入沉浸专注模式
            </p>
          </div>
          <Stamp
            text="TODAY"
            shape="rect"
            ink="ink"
            w={74}
            h={28}
            tilt={-2}
            seed="student-today-stamp"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <StickyNote color="yellow" seed="student-note-review" tilt>
            <StickyNoteTitle className="flex items-center gap-1.5 text-base font-bold">
              <BookMarked className="size-4 text-marker" />
              <span>今日到期记忆复习</span>
            </StickyNoteTitle>
            <StickyNoteContent className="space-y-2 text-sm leading-relaxed">
              <p>
                今日共有 <strong className="font-hand text-lg text-ink">{dueMistakesCount}</strong>{" "}
                道错题进入最佳巩固窗口，建议花 5 分钟完成翻卡自测。
              </p>
            </StickyNoteContent>
            <StickyNoteFooter className="pt-2">
              <Button type="button" size="sm" variant="outline" onClick={onOpenMistakeReview}>
                <span>开始翻卡复习</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </StickyNoteFooter>
          </StickyNote>

          <StickyNote color="blue" seed="student-note-assignments" tilt>
            <StickyNoteTitle className="flex items-center gap-1.5 text-base font-bold">
              <NotebookPen className="size-4 text-ink-you" />
              <span>待交活页作业</span>
            </StickyNoteTitle>
            <StickyNoteContent className="space-y-1.5 text-sm leading-relaxed">
              {pendingAssignments.length > 0 ? (
                <>
                  <p>
                    当前有 <strong className="font-hand text-lg text-ink">{pendingAssignments.length}</strong>{" "}
                    份待完成作业，最近一份：
                  </p>
                  <p className="line-clamp-2 font-bold text-ink">
                    {pendingAssignments[0]?.titleZh}
                  </p>
                </>
              ) : (
                <p>当前所有作业均已提交，真棒！可以去错题本或教材阅读台自由探索。</p>
              )}
            </StickyNoteContent>
            <StickyNoteFooter className="pt-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  const first = pendingAssignments[0];
                  if (first) {
                    onOpenAssignment(first.id);
                  } else {
                    onNavigateTab("assignments");
                  }
                }}
              >
                <span>{pendingAssignments.length > 0 ? "去写作业" : "查看作业本"}</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </StickyNoteFooter>
          </StickyNote>

          <StickyNote color="green" seed="student-note-tutor" tilt>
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
                onClick={() =>
                  onLaunchTutor({
                    sourceTab: "overview",
                    sourceLabel: "学习书桌",
                  })
                }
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
          <Paper stock="index-card" seed="student-weak-empty" className="p-5">
            <Empty>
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
                <IndexCard key={node.nodeId} seed={`weak-node-${node.nodeId}`} hole>
                  <IndexCardHeader className="h-auto min-h-[49px] flex-row items-start justify-between gap-2 pt-2 pb-2.5">
                    <div className="min-w-0 space-y-1">
                      <Badge variant="outline">{node.subjectZh}</Badge>
                      <IndexCardTitle className="font-hand text-base leading-snug font-bold text-ink">
                        {index + 1}. {node.nameZh}
                      </IndexCardTitle>
                    </div>
                    <Badge variant={node.masteryBand === "weak" ? "destructive" : "secondary"}>
                      {masteryBandLabel(node.masteryBand)}
                    </Badge>
                  </IndexCardHeader>
                  <IndexCardContent className="space-y-2.5 pt-2">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs text-ink-muted">
                        <span>当前掌握进度</span>
                        <span className="font-bold text-ink">{percent}%</span>
                      </div>
                      <Progress value={percent} />
                    </div>
                  </IndexCardContent>
                  <IndexCardFooter className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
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
          <Paper stock="graph" rules="graph" seed="student-today-schedule" className="h-full p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarDays className="size-4 text-ink-you" />
                <h2 className="font-hand text-lg font-bold text-ink">
                  今日课表摘要（{WEEKDAY_LABELS[todayKey] ?? "今日"}）
                </h2>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => onNavigateTab("schedule")}
              >
                <span>完整周课表</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </div>

            {todaySlots.length === 0 ? (
              <p className="text-sm text-ink-muted">今日暂无排课，适合自主复习和整理笔记。</p>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {todaySlots.slice(0, 4).map((slot) => (
                  <Paper
                    key={slot.id}
                    stock="slip"
                    seed={`today-slot-${slot.id}`}
                    className="flex items-center justify-between gap-2 p-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-hand text-base font-bold text-ink">
                        {slot.periodLabel} · {slot.subject}
                      </p>
                      <p className="truncate text-xs text-ink-muted">
                        {slot.startTime}-{slot.endTime} · {slot.room || "本班教室"}
                      </p>
                    </div>
                    {slot.overrideType ? (
                      <Stamp
                        text={slot.overrideType === "cancelled" ? "CANCEL" : "SHIFT"}
                        shape="rect"
                        ink="red"
                        w={56}
                        h={24}
                        tilt={-3}
                        seed={`slot-ovr-${slot.id}`}
                      />
                    ) : null}
                  </Paper>
                ))}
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
              <Badge variant={unreadAnnouncementsCount > 0 ? "destructive" : "outline"}>
                未读 {unreadAnnouncementsCount}
              </Badge>
            </div>

            {latestAnnouncement ? (
              <p className="line-clamp-2 rounded-sm border border-line-soft bg-paper-shade/40 px-3 py-2 text-xs text-ink-soft">
                最新：{latestAnnouncement.titleZh}
              </p>
            ) : null}

            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="overview-goto-announcements-btn"
                onClick={() => onNavigateTab("schedule")}
              >
                <span>前往处理回执</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </div>
          </Paper>

          {/* 课堂鼓励摘要卡 */}
          <Paper
            stock="index-card"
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
                text={`${encouragements?.totalFlowerCount ?? 0} STAR`}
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
                onClick={() => onNavigateTab("schedule")}
              >
                <span>查看鼓励墙</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </div>
          </Paper>
        </div>
      </div>

      {/* 5. 嵌入式上下文 AI 条 */}
      <InlineContextualAgentBar
        role="student"
        sectionLabel="学生自习本"
        activeTab="overview"
        userId={workspace?.currentUser?.id ?? null}
        studentId={workspace?.currentUser?.id ?? null}
        studentName={studentName}
        classId={hub?.enrolledClasses?.[0]?.id ?? workspace?.currentUser?.classId ?? null}
        classNameLabel={className}
        entities={[
          ...(pendingAssignments[0]
            ? [
                {
                  type: "assignment" as const,
                  id: pendingAssignments[0].id,
                  label: pendingAssignments[0].titleZh,
                },
              ]
            : []),
        ]}
        contextSummary={`待办作业 ${pendingAssignments.length} 份，今日到期错题 ${dueMistakesCount} 道，薄弱知识点 ${weakKnowledgeNodes.length} 个`}
        onCardAction={(card, action) =>
          handleStudentAgentCardAction(card, action, onNavigateTab, onOpenAssignment)
        }
        onActionUpdated={(action) => {
          if (shouldRefreshOnStudentActionUpdate(action)) {
            onRefreshHub?.();
          }
        }}
      />
    </div>
  );
}
