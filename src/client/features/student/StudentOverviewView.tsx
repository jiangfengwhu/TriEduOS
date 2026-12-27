import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Bell,
  BookMarked,
  CalendarDays,
  CheckCircle2,
  Heart,
  NotebookPen,
  Plus,
  Settings2,
  Sparkles,
  Target,
} from "lucide-react";
import type {
  ClassroomHighlightItem,
  ParentEncouragementItem,
  StudentEncouragementsResponse,
  StudentHubResponse,
  WorkspaceDashboardResponse,
} from "@shared/types";
import { acknowledgeAnnouncement } from "@/api";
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
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import { Tally } from "@/components/ui/tally";
import {
  formatShortDate,
  handleStudentAgentCardAction,
  masteryBandLabel,
  shouldRefreshOnStudentActionUpdate,
  useStudentSandboxWriteGuard,
  type StudentTabId,
  type TutorLaunchContext,
} from "./shared";

export interface StudentNotificationFocus {
  targetEntityId: string | null;
  category?: string | null;
  nonce: number;
}

export interface EncouragementFocusResolution {
  mode: "highlight" | "encouragement" | "wall";
  itemId: string | null;
}

export const ENCOURAGEMENT_HIGHLIGHT_DURATION_MS = 2000;

export function resolveEncouragementFocusTarget(
  targetEntityId: string | null | undefined,
  highlights: ClassroomHighlightItem[],
  recentEncouragements: ParentEncouragementItem[],
): EncouragementFocusResolution {
  const normalized = (targetEntityId ?? "").trim();
  if (!normalized) {
    return { mode: "wall", itemId: null };
  }
  const matchedHighlight = highlights.find((h) => h.id === normalized);
  if (matchedHighlight) {
    return { mode: "highlight", itemId: matchedHighlight.id };
  }
  const matchedEnc = recentEncouragements.find(
    (e) => e.id === normalized || e.targetId === normalized,
  );
  if (matchedEnc) {
    return { mode: "encouragement", itemId: matchedEnc.id };
  }
  return { mode: "wall", itemId: null };
}

export interface StudentOverviewViewProps {
  workspace: WorkspaceDashboardResponse | null;
  hub: StudentHubResponse | null;
  encouragements: StudentEncouragementsResponse | null;
  notificationFocus?: StudentNotificationFocus | null;
  onClearNotificationFocus?: () => void;
  onNavigateTab: (tab: StudentTabId) => void;
  onOpenAssignment: (assignmentId: string) => void;
  onOpenMistakeReview: () => void;
  onLaunchTutor: (ctx?: TutorLaunchContext) => void;
  onOpenJoinClass: () => void;
  onOpenSettings: () => void;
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
  notificationFocus,
  onClearNotificationFocus,
  onNavigateTab,
  onOpenAssignment,
  onOpenMistakeReview,
  onLaunchTutor,
  onOpenJoinClass,
  onOpenSettings,
  onRefreshHub,
}: StudentOverviewViewProps) {
  const { guardWrite } = useStudentSandboxWriteGuard();
  const [ackedIds, setAckedIds] = useState<Record<string, boolean>>({});
  const [highlightedTarget, setHighlightedTarget] = useState<EncouragementFocusResolution | null>(
    null,
  );
  const encouragementWallRef = useRef<HTMLDivElement | null>(null);
  const highlightItemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const encouragementItemRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const allHighlights = useMemo(() => encouragements?.highlights ?? [], [encouragements?.highlights]);
  const allRecentEncouragements = useMemo(
    () => encouragements?.recentEncouragements ?? [],
    [encouragements?.recentEncouragements],
  );

  useEffect(() => {
    if (!notificationFocus) return;
    const resolved = resolveEncouragementFocusTarget(
      notificationFocus.targetEntityId,
      allHighlights,
      allRecentEncouragements,
    );
    setHighlightedTarget(resolved);

    const scrollTarget = () => {
      let node: HTMLElement | null = null;
      if (resolved.mode === "highlight" && resolved.itemId) {
        node = highlightItemRefs.current[resolved.itemId] ?? null;
      } else if (resolved.mode === "encouragement" && resolved.itemId) {
        node = encouragementItemRefs.current[resolved.itemId] ?? null;
      }
      if (!node) {
        node = encouragementWallRef.current;
      }
      if (node && typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    };

    const rafId =
      typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame(scrollTarget)
        : null;
    if (rafId === null) {
      scrollTarget();
    }

    const timer = setTimeout(() => {
      setHighlightedTarget(null);
      onClearNotificationFocus?.();
    }, ENCOURAGEMENT_HIGHLIGHT_DURATION_MS);

    return () => {
      if (rafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
      }
      clearTimeout(timer);
    };
  }, [
    notificationFocus,
    allHighlights,
    allRecentEncouragements,
    onClearNotificationFocus,
  ]);

  const visibleHighlights = useMemo(() => {
    const base = allHighlights.slice(0, 3);
    if (
      highlightedTarget?.mode === "highlight" &&
      highlightedTarget.itemId &&
      !base.some((h) => h.id === highlightedTarget.itemId)
    ) {
      const target = allHighlights.find((h) => h.id === highlightedTarget.itemId);
      if (target) return [target, ...base.slice(0, 2)];
    }
    return base;
  }, [allHighlights, highlightedTarget]);

  const visibleEncouragements = useMemo(() => {
    const base = allRecentEncouragements.slice(0, 3);
    if (
      highlightedTarget?.mode === "encouragement" &&
      highlightedTarget.itemId &&
      !base.some((e) => e.id === highlightedTarget.itemId)
    ) {
      const target = allRecentEncouragements.find((e) => e.id === highlightedTarget.itemId);
      if (target) return [target, ...base.slice(0, 2)];
    }
    return base;
  }, [allRecentEncouragements, highlightedTarget]);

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

  const announcements = useMemo(
    () => (hub?.announcements?.length ? hub.announcements : workspace?.announcements ?? []).slice(0, 3),
    [hub?.announcements, workspace?.announcements],
  );

  const dailyGoal = hub?.dailyActivity?.dailyGoal;
  const dailyGoalPercent =
    dailyGoal && dailyGoal.total > 0
      ? Math.min(100, Math.round((dailyGoal.completed / dailyGoal.total) * 100))
      : 0;

  const contextSummary = `${schoolName} · ${className} · 待完成作业 ${pendingAssignments.length} 项 · 今日待复习错题 ${dueMistakesCount} 道`;

  const handleAcknowledge = async (announcementId: string) => {
    if (!guardWrite("确认已读班级公告")) return;
    try {
      await acknowledgeAnnouncement(announcementId);
      setAckedIds((prev) => ({ ...prev, [announcementId]: true }));
      toast.success("已提交班级公告已读回执");
      onRefreshHub?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交已读回执失败");
    }
  };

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
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button type="button" size="sm" onClick={onOpenJoinClass}>
                <Plus className="size-4" />
                <span>加入班级</span>
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={onOpenSettings}>
                <Settings2 className="size-4" />
                <span>个人 AI 配置</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onNavigateTab("textbooks")}
              >
                <span>打开教材阅读台</span>
              </Button>
            </div>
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
                onClick={() => onLaunchTutor()}
              >
                <span>打开启发对话</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </StickyNoteFooter>
          </StickyNote>
        </div>
      </Paper>

      {/* 3. 薄弱知识点 Top 3 索引卡 */}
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
            onClick={() => onNavigateTab("knowledge-graph")}
          >
            <span>查看方格纸知识图谱</span>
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
                  <IndexCardContent className="space-y-3 pt-2">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs text-ink-muted">
                        <span>当前掌握进度</span>
                        <span className="font-bold text-ink">{percent}%</span>
                      </div>
                      <Progress value={percent} />
                    </div>
                    <div className="flex items-center justify-between text-xs text-ink-muted">
                      <span>累计练习 {node.attempts} 次</span>
                      <Tally
                        count={Math.max(1, node.attempts)}
                        size="sm"
                        tone="ink"
                        seed={`weak-tally-${node.nodeId}`}
                      />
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
                      onClick={() => onNavigateTab("knowledge-graph")}
                    >
                      看图谱
                    </Button>
                  </IndexCardFooter>
                </IndexCard>
              );
            })}
          </div>
        )}
      </section>

      {/* 4. 今日课表摘要 + 班级公告 + 老师/家长鼓励贴纸区 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="flex flex-col gap-6 lg:col-span-7">
          {/* 今日课表摘要 */}
          <Paper stock="graph" rules="graph" seed="student-today-schedule" className="p-5">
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

          {/* 班级公告 */}
          <Paper stock="paper" seed="student-overview-announcements" className="p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bell className="size-4 text-marker" />
                <h2 className="font-hand text-lg font-bold text-ink">最新班级公告</h2>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => onNavigateTab("schedule")}
              >
                <span>全部公告</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </div>

            {announcements.length === 0 ? (
              <p className="text-sm text-ink-muted">近期暂无新公告。</p>
            ) : (
              <div className="space-y-3">
                {announcements.map((ann) => {
                  const isAcked = Boolean(ann.acknowledgedByMe || ackedIds[ann.id]);
                  return (
                    <Paper
                      key={ann.id}
                      stock="slip"
                      seed={`overview-ann-${ann.id}`}
                      className="space-y-2 p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-hand text-base font-bold text-ink">
                            {ann.titleZh}
                          </span>
                          {ann.isPinned ? <Badge variant="secondary">置顶</Badge> : null}
                        </div>
                        <span className="text-xs text-ink-muted">
                          {formatShortDate(ann.publishedAt)}
                        </span>
                      </div>
                      <p className="text-sm leading-relaxed text-ink-soft">{ann.bodyZh}</p>
                      <div className="flex justify-end">
                        {isAcked ? (
                          <Badge variant="outline" className="gap-1 text-xs text-green">
                            <CheckCircle2 className="size-3" />
                            已确认收到
                          </Badge>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => void handleAcknowledge(ann.id)}
                          >
                            确认已读回执
                          </Button>
                        )}
                      </div>
                    </Paper>
                  );
                })}
              </div>
            )}
          </Paper>
        </div>

        {/* 右侧：老师/家长鼓励贴纸区 */}
        <div
          ref={encouragementWallRef}
          className={`flex flex-col gap-4 rounded-md transition-colors duration-300 lg:col-span-5 ${
            highlightedTarget?.mode === "wall" ? "ring-2 ring-red/70 bg-red/5 p-1.5" : ""
          }`}
          data-testid="student-encouragement-wall"
          data-highlighted={highlightedTarget?.mode === "wall" ? "true" : "false"}
        >
          <Paper stock="index-card" seed="student-encouragement-wall" className="space-y-4 p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-1.5 font-hand text-lg font-bold text-ink">
                  <Heart className="size-4 text-red" />
                  <span>老师与家长鼓励贴纸</span>
                </h2>
                <p className="text-xs text-ink-muted">
                  每一次认真思考都被看见，攒满小红花继续加油
                </p>
              </div>
              <Seal
                variant="wax"
                text={`${encouragements?.totalFlowerCount ?? 3} STAR`}
                tone="red"
                size={52}
                seed="student-flower-seal"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
              <Badge variant="secondary">
                本周表扬 {encouragements?.weeklyPraiseCount ?? 0} 次
              </Badge>
              <Badge variant="outline">
                累计鼓励 {encouragements?.totalEncouragementCount ?? 0} 条
              </Badge>
            </div>

            <div className="space-y-3">
              {visibleHighlights.map((item) => {
                const isHighlighted =
                  highlightedTarget?.mode === "highlight" && highlightedTarget.itemId === item.id;
                return (
                  <div
                    key={item.id}
                    ref={(el) => {
                      highlightItemRefs.current[item.id] = el;
                    }}
                    data-testid={`student-highlight-item-${item.id}`}
                    data-highlighted={isHighlighted ? "true" : "false"}
                    className={`rounded-md transition-colors duration-300 ${
                      isHighlighted ? "ring-2 ring-red/70 bg-red/5 p-1.5" : ""
                    }`}
                  >
                    <StickyNote color="pink" seed={`hl-${item.id}`} tilt>
                      <StickyNoteTitle className="flex items-center justify-between text-sm font-bold">
                        <span>课堂闪光点 · {item.labelZh}</span>
                        <Stamp
                          text={`+${item.delta}`}
                          shape="round"
                          ink="red"
                          size={36}
                          tilt={-6}
                          seed={`hl-stamp-${item.id}`}
                        />
                      </StickyNoteTitle>
                      <StickyNoteContent className="text-xs leading-relaxed">
                        {item.comment || "课堂表现专注，积极参与小组讨论！"}
                      </StickyNoteContent>
                      <StickyNoteFooter className="text-xs text-ink-muted">
                        {item.teacherName} 老师 · {formatShortDate(item.createdAt)}
                      </StickyNoteFooter>
                    </StickyNote>
                  </div>
                );
              })}

              {visibleEncouragements.map((enc) => {
                const isHighlighted =
                  highlightedTarget?.mode === "encouragement" &&
                  highlightedTarget.itemId === enc.id;
                return (
                  <div
                    key={enc.id}
                    ref={(el) => {
                      encouragementItemRefs.current[enc.id] = el;
                    }}
                    data-testid={`student-encouragement-item-${enc.id}`}
                    data-highlighted={isHighlighted ? "true" : "false"}
                    className={`rounded-md transition-colors duration-300 ${
                      isHighlighted ? "ring-2 ring-red/70 bg-red/5 p-1.5" : ""
                    }`}
                  >
                    <StickyNote color="yellow" seed={`enc-${enc.id}`} tilt>
                      <StickyNoteTitle className="text-sm font-bold">
                        来自 {enc.parentName} 的鼓励便签
                      </StickyNoteTitle>
                      <StickyNoteContent className="text-xs leading-relaxed">
                        {enc.note || "今天的进步真让人开心，注意劳逸结合！"}
                      </StickyNoteContent>
                    </StickyNote>
                  </div>
                );
              })}

              {visibleHighlights.length === 0 && visibleEncouragements.length === 0 ? (
                <StickyNote color="yellow" seed="enc-default" tilt>
                  <StickyNoteTitle className="text-sm font-bold">学习小纸条</StickyNoteTitle>
                  <StickyNoteContent className="text-xs leading-relaxed">
                    今天按时翻开活页本就是很棒的开始，一步一步来，稳稳进步！
                  </StickyNoteContent>
                </StickyNote>
              ) : null}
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
        contextSummary={contextSummary}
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
