import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Award,
  Bell,
  BookOpenCheck,
  CalendarHeart,
  CheckCheck,
  CheckCircle2,
  Flower2,
  HandHeart,
  Heart,
  MessageCircleHeart,
  Pin,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import type {
  AnnouncementItem,
  ClassroomHighlightItem,
  EncouragementReactionType,
  LinkedChildSummary,
  ParentChildHubResponse,
  ParentTimelineEvent,
  WorkspaceDashboardResponse,
} from "@shared/types";
import {
  acknowledgeAnnouncement,
  buildStorageDownloadUrl,
  sendParentEncouragement,
} from "@/api";
import { ReadAloudButton } from "@/features/shared/ReadAloudButton";
import { VoiceAudioBubble } from "@/features/shared/VoiceAudioBubble";
import { normalizePercentage0To100, scopeParentHubForChild } from "@/lib/parent-hub";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Highlight } from "@/components/ui/highlight";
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
import { Textarea } from "@/components/ui/textarea";
import {
  formatParentDate,
  relationshipLabel,
  useParentSandboxWriteGuard,
  type ParentTabId,
} from "./shared";

export interface ParentOverviewViewProps {
  workspace: WorkspaceDashboardResponse | null;
  activeChild: LinkedChildSummary;
  hub: ParentChildHubResponse | null;
  hubError?: string | null;
  onRetryHub?: () => void;
  onNavigateTab: (tab: ParentTabId) => void;
  onRefreshChildHub?: () => void;
  notificationFocus?: {
    targetEntityId: string | null;
    category?: string | null;
    nonce: number;
  } | null;
  onClearNotificationFocus?: () => void;
}

const FOCUS_HIGHLIGHT_DURATION_MS = 4500;

const STICKY_COLORS: Array<"yellow" | "green" | "blue" | "pink"> = [
  "yellow",
  "green",
  "blue",
  "pink",
];

export function ParentOverviewView({
  workspace,
  activeChild,
  hub,
  hubError,
  onRetryHub,
  onNavigateTab,
  onRefreshChildHub,
  notificationFocus,
  onClearNotificationFocus,
}: ParentOverviewViewProps) {
  const { guardWrite } = useParentSandboxWriteGuard();
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [optimisticReactions, setOptimisticReactions] = useState<
    Record<string, { flower: number; clap: number; heart: number; note?: string }>
  >({});
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [ackedNoticeIds, setAckedNoticeIds] = useState<Record<string, boolean>>({});
  const [ackingNoticeId, setAckingNoticeId] = useState<string | null>(null);
  const [batchAckingNotices, setBatchAckingNotices] = useState(false);
  const [highlightedAssignmentId, setHighlightedAssignmentId] = useState<string | null>(null);
  const [highlightedHighlightId, setHighlightedHighlightId] = useState<string | null>(null);
  const assignmentRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const highlightRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    setSendingId(null);
    setOptimisticReactions({});
    setEditingNoteId(null);
    setNoteDraft("");
    setAckedNoticeIds({});
    setAckingNoticeId(null);
    setBatchAckingNotices(false);
    setHighlightedAssignmentId(null);
    setHighlightedHighlightId(null);
  }, [activeChild.studentId]);

  const scopedHub = useMemo(
    () => scopeParentHubForChild(hub, activeChild.studentId),
    [activeChild.studentId, hub],
  );

  const matchedChildSummary =
    workspace?.childSummary?.studentId === activeChild.studentId ? workspace.childSummary : null;
  const hasHubErrorWithoutData = Boolean(hubError) && !scopedHub;

  const assignmentSummary = scopedHub?.assignmentSummary ?? {
    total: activeChild.totalAssignments ?? matchedChildSummary?.totalAssignments ?? 0,
    completed: activeChild.completedAssignments ?? matchedChildSummary?.completedAssignments ?? 0,
    graded: 0,
    pending: Math.max(
      0,
      (activeChild.totalAssignments ?? matchedChildSummary?.totalAssignments ?? 0) -
        (activeChild.completedAssignments ?? matchedChildSummary?.completedAssignments ?? 0),
    ),
    averageScore: null,
  };

  const assignmentPercent =
    assignmentSummary.total > 0
      ? Math.round((assignmentSummary.completed / assignmentSummary.total) * 100)
      : 100;

  const attendanceRate = hasHubErrorWithoutData
    ? null
    : normalizePercentage0To100(
        scopedHub?.attendanceSummary?.rate ??
          activeChild.attendanceRate ??
          matchedChildSummary?.attendanceRate ??
          null,
      );

  const mistakesSummary = scopedHub?.mistakesSummary ?? {
    total: 0,
    mastered: 0,
    reviewing: 0,
    unmastered: 0,
    masteryRate: 0,
    bySubject: [],
  };

  const mistakePercent = hasHubErrorWithoutData
    ? null
    : mistakesSummary.total > 0
      ? (normalizePercentage0To100((mistakesSummary.mastered / mistakesSummary.total) * 100, 0) ?? 0)
      : (normalizePercentage0To100(mistakesSummary.masteryRate, 0) ?? 0);

  const highlights: ClassroomHighlightItem[] = useMemo(() => {
    return scopedHub?.classroomHighlights?.items ?? [];
  }, [scopedHub?.classroomHighlights?.items]);

  const timeline: ParentTimelineEvent[] = useMemo(() => {
    return (scopedHub?.timeline ?? []).slice(0, 6);
  }, [scopedHub?.timeline]);

  const announcements: AnnouncementItem[] = useMemo(() => {
    return scopedHub?.announcements ?? [];
  }, [scopedHub?.announcements]);

  const unreadAnnouncements = useMemo(() => {
    return announcements.filter((ann) => !ann.acknowledgedByMe && !ackedNoticeIds[ann.id]);
  }, [ackedNoticeIds, announcements]);

  const gradedFeedbackAssignments = useMemo(() => {
    const allGraded = (scopedHub?.assignments ?? []).filter(
      (asg) =>
        asg.submissionStatus === "graded" &&
        !asg.gradePendingRelease &&
        (Boolean(asg.feedback?.trim()) || Boolean(asg.voiceFeedbackKey)),
    );
    const sliced = allGraded.slice(0, 4);
    const targetId = notificationFocus?.targetEntityId?.trim();
    if (targetId && !sliced.some((asg) => asg.id === targetId)) {
      const focused = allGraded.find((asg) => asg.id === targetId);
      if (focused) {
        return [focused, ...sliced];
      }
    }
    return sliced;
  }, [notificationFocus?.targetEntityId, scopedHub?.assignments]);

  const visibleHighlights = useMemo(() => {
    const sliced = highlights.slice(0, 6);
    const targetId = notificationFocus?.targetEntityId?.trim();
    if (targetId && !sliced.some((item) => item.id === targetId)) {
      const focused = highlights.find((item) => item.id === targetId);
      if (focused) {
        return [focused, ...sliced];
      }
    }
    return sliced;
  }, [highlights, notificationFocus?.targetEntityId]);

  // 深链与通知聚焦：等待新子女 scopedHub 加载完成后精准滚动并短暂高亮目标作业或课堂表扬
  useEffect(() => {
    const targetId = notificationFocus?.targetEntityId?.trim();
    if (!targetId || !scopedHub) return;

    const matchedAssignment = gradedFeedbackAssignments.find((asg) => asg.id === targetId);
    if (matchedAssignment) {
      setHighlightedAssignmentId(targetId);
      setHighlightedHighlightId(null);

      const scrollTarget = () => {
        const node = assignmentRefs.current[targetId];
        if (node && typeof node.scrollIntoView === "function") {
          node.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      };
      const rafId =
        typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
          ? window.requestAnimationFrame(scrollTarget)
          : null;
      if (rafId === null) scrollTarget();

      const timer = setTimeout(() => {
        setHighlightedAssignmentId(null);
        onClearNotificationFocus?.();
      }, FOCUS_HIGHLIGHT_DURATION_MS);

      return () => {
        if (rafId !== null && typeof window !== "undefined") {
          window.cancelAnimationFrame(rafId);
        }
        clearTimeout(timer);
      };
    }

    const matchedHighlight = visibleHighlights.find((item) => item.id === targetId);
    if (matchedHighlight) {
      setHighlightedHighlightId(targetId);
      setHighlightedAssignmentId(null);

      const scrollTarget = () => {
        const node = highlightRefs.current[targetId];
        if (node && typeof node.scrollIntoView === "function") {
          node.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      };
      const rafId =
        typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
          ? window.requestAnimationFrame(scrollTarget)
          : null;
      if (rafId === null) scrollTarget();

      const timer = setTimeout(() => {
        setHighlightedHighlightId(null);
        onClearNotificationFocus?.();
      }, FOCUS_HIGHLIGHT_DURATION_MS);

      return () => {
        if (rafId !== null && typeof window !== "undefined") {
          window.cancelAnimationFrame(rafId);
        }
        clearTimeout(timer);
      };
    }
    return undefined;
  }, [
    gradedFeedbackAssignments,
    notificationFocus,
    onClearNotificationFocus,
    scopedHub,
    visibleHighlights,
  ]);

  const weeklyPraiseCount =
    scopedHub?.classroomHighlights?.weeklyPraiseCount ?? highlights.length;

  const handleQuickReaction = async (
    item: ClassroomHighlightItem,
    reactionType: EncouragementReactionType,
    customNote?: string,
  ): Promise<boolean> => {
    if (!guardWrite("给孩子发送温暖鼓励")) return false;
    setSendingId(`${item.id}-${reactionType}`);
    try {
      const res = await sendParentEncouragement(activeChild.studentId, {
        targetType: "behavior_log",
        targetId: item.id,
        reactionType,
        note: customNote?.trim() || undefined,
      });
      setOptimisticReactions((prev) => ({
        ...prev,
        [item.id]: {
          flower: res.summary.flowerCount,
          clap: res.summary.clapCount,
          heart: res.summary.heartCount,
          note: customNote?.trim() || prev[item.id]?.note,
        },
      }));
      toast.success(
        reactionType === "flower"
          ? `已给 ${activeChild.displayName} 送出一朵小红花！`
          : reactionType === "clap"
            ? `已为 ${activeChild.displayName} 鼓掌点赞！`
            : `鼓励便签已贴到 ${activeChild.displayName} 的书桌！`,
      );
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发送鼓励失败，请稍后重试");
      return false;
    } finally {
      setSendingId(null);
    }
  };

  const handleSendNoteSubmit = async (item: ClassroomHighlightItem) => {
    if (!noteDraft.trim()) {
      toast.error("请先写一句温暖的鼓励话语");
      return;
    }
    const ok = await handleQuickReaction(item, "heart", noteDraft);
    if (ok) {
      setNoteDraft("");
      setEditingNoteId(null);
    }
  };

  const handleAckSingleNotice = async (id: string) => {
    if (!guardWrite("确认班级通知已读回执")) return;
    setAckingNoticeId(id);
    try {
      await acknowledgeAnnouncement(id);
      setAckedNoticeIds((prev) => ({ ...prev, [id]: true }));
      toast.success("已提交通知已读回执");
      onRefreshChildHub?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交回执失败");
    } finally {
      setAckingNoticeId(null);
    }
  };

  const handleAckAllNotices = async () => {
    if (unreadAnnouncements.length === 0) return;
    if (!guardWrite("一键确认全部通知已读回执")) return;
    setBatchAckingNotices(true);
    try {
      const results = await Promise.allSettled(
        unreadAnnouncements.map(async (ann) => {
          await acknowledgeAnnouncement(ann.id);
          return ann.id;
        }),
      );
      const succeededIds = results
        .filter((r): r is PromiseFulfilledResult<string> => r.status === "fulfilled")
        .map((r) => r.value);
      const failedCount = results.length - succeededIds.length;
      if (succeededIds.length > 0) {
        setAckedNoticeIds((prev) => {
          const next = { ...prev };
          for (const id of succeededIds) next[id] = true;
          return next;
        });
        onRefreshChildHub?.();
      }
      if (failedCount === 0) {
        toast.success(`已一次性确认 ${succeededIds.length} 条通知回执`);
      } else if (succeededIds.length > 0) {
        toast.warning(`已确认 ${succeededIds.length} 条通知，另有 ${failedCount} 条失败，请稍后重试`);
      } else {
        toast.error("批量提交回执失败，请稍后重试");
      }
    } finally {
      setBatchAckingNotices(false);
    }
  };

  return (
    <div className="flex flex-col gap-6" data-parent-view="overview">
      {hubError ? (
        <Alert
          variant="destructive"
          seed={`parent-hub-error-${activeChild.studentId}`}
          data-testid="parent-hub-error-alert"
          className="print:hidden"
        >
          <AlertCircle className="size-4" />
          <AlertTitle>伴学概况暂时未能加载</AlertTitle>
          <AlertDescription className="flex w-full flex-wrap items-center justify-between gap-3">
            <span>{hubError}</span>
            {onRetryHub ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="parent-hub-retry-btn"
                onClick={onRetryHub}
              >
                <RefreshCw className="size-3.5" />
                <span>重新加载</span>
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* 顶部横线活页欢迎纸眉 */}
      <Paper stock="paper" rules="ruled" seed={`parent-hero-${activeChild.studentId}`} className="p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <p className="text-sm text-ink-muted">
              {workspace?.school.name ?? "三元示范学校"} ·{" "}
              {relationshipLabel(activeChild.relationship)}的伴学手账
            </p>
            <h2 className="font-hand text-2xl font-bold text-ink sm:text-3xl">
              {workspace?.currentUser.displayName ?? "家长"}，看看{" "}
              <Highlight tone="yellow" cover="under" seed="parent-child-name-hi">
                {activeChild.displayName}
              </Highlight>{" "}
              这周的闪光足迹
            </h2>
            <p className="text-sm text-ink-soft">
              {activeChild.className || "所在班级"} · 专注记录日常进步、习惯养成与课堂高光时刻
            </p>
          </div>

          <div className="flex items-center gap-3">
            <Seal
              variant="scallop"
              text="温暖"
              tone="green"
              textColor="paper"
              size={44}
              seed="parent-overview-seal"
              decorative
            />
            <Stamp
              text="温暖陪伴"
              shape="rect"
              ink="green"
              w={88}
              h={30}
              tilt={-2}
              seed="parent-overview-stamp"
            />
          </div>
        </div>

        <Separator className="my-5" />

        {/* 今日伴学快照 3 张 IndexCard */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <IndexCard seed="parent-kpi-assignments" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center justify-between text-sm text-ink-muted">
                <span className="flex items-center gap-1.5">
                  <BookOpenCheck className="size-4 text-ink-you" />
                  <span>作业与批改进度</span>
                </span>
                <Badge variant="secondary" className="ll-num tabular-nums">{assignmentPercent}%</Badge>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="space-y-2.5">
              <div className="flex items-baseline gap-2">
                <span className="ll-num font-hand text-3xl font-bold tabular-nums text-ink">
                  {assignmentSummary.completed}/{assignmentSummary.total}
                </span>
                <span className="ll-num text-xs tabular-nums text-ink-muted">
                  已批改 {assignmentSummary.graded} 份
                </span>
              </div>
              <Progress value={assignmentPercent} aria-label="作业完成进度" />
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">
              {assignmentSummary.pending > 0
                ? `还有 ${assignmentSummary.pending} 项作业待完成，可温和提醒`
                : "本周作业已全部按时完成，节奏很稳！"}
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="parent-kpi-attendance" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center justify-between text-sm text-ink-muted">
                <span className="flex items-center gap-1.5">
                  <CalendarHeart className="size-4 text-green" />
                  <span>近期出勤状态</span>
                </span>
                <Tally
                  count={Math.max(1, Math.min(15, scopedHub?.attendanceSummary?.present ?? 5))}
                  size="sm"
                  tone="green"
                  seed="parent-attendance-tally"
                />
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="space-y-2.5">
              <div className="flex items-baseline gap-2">
                <span
                  className="ll-num font-hand text-3xl font-bold tabular-nums text-ink"
                  data-testid="parent-overview-attendance-rate"
                >
                  {attendanceRate !== null ? `${attendanceRate}%` : "—"}
                </span>
                <span className="ll-num text-xs tabular-nums text-ink-muted">
                  {hasHubErrorWithoutData
                    ? "出勤数据待重新加载"
                    : `正常出勤 ${scopedHub?.attendanceSummary?.present ?? 0} 次`}
                </span>
              </div>
              <Progress value={attendanceRate ?? 0} aria-label="出勤率" />
            </IndexCardContent>
            <IndexCardFooter className="flex items-center justify-between text-xs text-ink-muted">
              <span className="ll-num tabular-nums">请假 {scopedHub?.attendanceSummary?.excused ?? 0} 次</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => onNavigateTab("timetable")}
              >
                去课表/请假
              </Button>
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="parent-kpi-mistakes" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center justify-between text-sm text-ink-muted">
                <span className="flex items-center gap-1.5">
                  <Sparkles className="size-4 text-marker" />
                  <span>错题巩固进度</span>
                </span>
                <Tally
                  count={Math.max(0, Math.min(15, mistakesSummary.mastered))}
                  size="sm"
                  tone="blue"
                  seed="parent-mistakes-tally"
                />
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="space-y-2.5">
              <div className="flex items-baseline gap-2">
                <span className="ll-num font-hand text-3xl font-bold tabular-nums text-ink">
                  {mistakesSummary.mastered}/{mistakesSummary.total}
                </span>
                <span
                  className="ll-num text-xs tabular-nums text-ink-muted"
                  data-testid="parent-overview-mistake-rate"
                >
                  巩固中 {mistakesSummary.reviewing} 题 · 掌握率{" "}
                  {mistakePercent !== null ? `${mistakePercent}%` : "—"}
                </span>
              </div>
              <Progress value={mistakePercent ?? 0} aria-label="错题巩固率" />
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">
              每一次错题复盘，都是在为下一次自信答题铺路
            </IndexCardFooter>
          </IndexCard>
        </div>
      </Paper>

      {/* 近期作业批改与老师语音/文字评语（低焦虑家长卡片） */}
      {gradedFeedbackAssignments.length > 0 ? (
        <Paper
          stock="paper"
          seed={`parent-graded-feedback-${activeChild.studentId}`}
          data-testid="parent-graded-feedback-section"
          className="space-y-4 p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
              <BookOpenCheck className="size-5 text-ink-you" />
              <span>近期作业评语与语音反馈</span>
            </h3>
            <Badge variant="outline">{gradedFeedbackAssignments.length} 份已批改</Badge>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {gradedFeedbackAssignments.map((asg) => {
              const isHighlighted = highlightedAssignmentId === asg.id;
              return (
                <div
                  key={asg.id}
                  ref={(el) => {
                    assignmentRefs.current[asg.id] = el;
                  }}
                  data-assignment-id={asg.id}
                  data-highlighted={isHighlighted ? "true" : undefined}
                  className={
                    isHighlighted
                      ? "rounded-sm ring-2 ring-marker ring-offset-2 ring-offset-paper"
                      : undefined
                  }
                >
                  <StickyNote
                    color="yellow"
                    seed={`parent-asg-fb-${asg.id}`}
                    tilt={false}
                    className="w-full max-w-none"
                  >
                <StickyNoteTitle className="flex flex-wrap items-center justify-between gap-2 text-sm font-bold">
                  <span className="truncate">{asg.titleZh}</span>
                  <div className="flex items-center gap-1.5">
                    {asg.score !== null ? (
                      <Badge variant="secondary" className="ll-num tabular-nums">
                        {asg.score}/{asg.maxScore}
                      </Badge>
                    ) : null}
                    {asg.feedback?.trim() ? (
                      <ReadAloudButton
                        text={asg.feedback}
                        label="朗读"
                        testId={`parent-asg-feedback-tts-${asg.id}`}
                      />
                    ) : null}
                  </div>
                </StickyNoteTitle>
                <StickyNoteContent className="space-y-2.5 text-sm leading-relaxed">
                  {asg.feedback?.trim() ? <p>{asg.feedback}</p> : null}
                  {asg.voiceFeedbackKey ? (
                    <VoiceAudioBubble
                      src={buildStorageDownloadUrl(asg.voiceFeedbackKey, "inline")}
                      durationSec={asg.voiceFeedbackDurationSec}
                      label="老师语音评语"
                      compact
                      testId={`parent-asg-voice-feedback-${asg.id}`}
                    />
                  ) : null}
                </StickyNoteContent>
                    <StickyNoteFooter className="text-xs text-ink-muted">
                      {asg.courseNameZh} · {formatParentDate(asg.gradedAt)}
                    </StickyNoteFooter>
                  </StickyNote>
                </div>
              );
            })}
          </div>
        </Paper>
      ) : null}

      {/* 课堂闪光点与表扬便签墙 */}
      <Paper stock="kraft" seed={`parent-praise-wall-${activeChild.studentId}`} className="space-y-4 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h3 className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
              <Award className="size-5 text-marker" />
              <span>课堂闪光点与表扬便签墙</span>
            </h3>
            <p className="ll-num text-sm tabular-nums text-ink-soft">
              本周共收获 {weeklyPraiseCount} 次老师表扬，点一点下方按钮给孩子送出小红花或手写鼓励便签
            </p>
          </div>
          <Seal
            variant="starburst"
            text="STAR"
            tone="marker"
            size={44}
            seed="parent-praise-wall-seal"
            decorative
          />
        </div>

        {highlights.length === 0 ? (
          <Paper stock="paper" seed="parent-praise-empty" className="p-6">
            <Empty>
              <EmptyMedia doodle="flower" size={76} seed="parent-praise-empty-doodle" />
              <EmptyHeader>
                <EmptyTitle>等待本周的第一朵小红花</EmptyTitle>
                <EmptyDescription>
                  老师在课堂上为 {activeChild.displayName} 点赞表扬后，闪光便签会第一时间贴在这里。
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </Paper>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {visibleHighlights.map((item, idx) => {
              const color = STICKY_COLORS[idx % STICKY_COLORS.length];
              const opt = optimisticReactions[item.id];
              const flowerCount = opt?.flower ?? item.encouragement.flowerCount;
              const clapCount = opt?.clap ?? item.encouragement.clapCount;
              const heartCount = opt?.heart ?? item.encouragement.heartCount;
              const myNote = opt?.note ?? item.encouragement.myNote;
              const isHighlighted = highlightedHighlightId === item.id;

              return (
                <div
                  key={item.id}
                  ref={(el) => {
                    highlightRefs.current[item.id] = el;
                  }}
                  data-highlight-id={item.id}
                  data-highlighted={isHighlighted ? "true" : undefined}
                  className={
                    isHighlighted
                      ? "rounded-sm ring-2 ring-marker ring-offset-2 ring-offset-paper"
                      : undefined
                  }
                >
                  <StickyNote
                    color={color}
                    seed={`praise-note-${item.id}`}
                    tilt={idx % 2 === 0}
                    className="w-full max-w-none"
                  >
                  <StickyNoteTitle className="flex items-center justify-between gap-2 text-base font-bold">
                    <span>{item.labelZh}</span>
                    <Badge variant="secondary">+{Math.abs(item.delta || 1)}</Badge>
                  </StickyNoteTitle>
                  <StickyNoteContent className="space-y-2 text-sm leading-relaxed">
                    <p>{item.comment || `${item.teacherName} 老师在课堂上表扬了 ${activeChild.displayName} 的出色表现。`}</p>
                    <p className="text-xs text-ink-muted">
                      {item.teacherName} 老师 · {item.subject || item.className} ·{" "}
                      {formatParentDate(item.createdAt)}
                    </p>
                    {myNote ? (
                      <p className="rounded-sm border border-line-soft bg-paper/70 px-2.5 py-1.5 font-hand text-xs text-ink-you">
                        我的鼓励：「{myNote}」
                      </p>
                    ) : null}
                  </StickyNoteContent>
                  <StickyNoteFooter className="flex flex-col items-stretch gap-2 pt-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        disabled={sendingId === `${item.id}-flower`}
                        onClick={() => void handleQuickReaction(item, "flower")}
                      >
                        <Flower2 className="size-3.5 text-marker" />
                        <span>小红花 ({flowerCount})</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        disabled={sendingId === `${item.id}-clap`}
                        onClick={() => void handleQuickReaction(item, "clap")}
                      >
                        <HandHeart className="size-3.5 text-green" />
                        <span>鼓掌 ({clapCount})</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={editingNoteId === item.id ? "secondary" : "ghost"}
                        className="h-7 px-2 text-xs"
                        data-testid={`praise-write-note-${item.id}`}
                        aria-expanded={editingNoteId === item.id}
                        onClick={() => {
                          if (editingNoteId === item.id) {
                            setEditingNoteId(null);
                            setNoteDraft("");
                          } else {
                            setEditingNoteId(item.id);
                            setNoteDraft(myNote ?? "");
                          }
                        }}
                      >
                        <MessageCircleHeart className="size-3.5 text-ink-you" />
                        <span>写便签 ({heartCount})</span>
                      </Button>
                    </div>

                    {editingNoteId === item.id ? (
                      <div
                        className="space-y-2 rounded-sm border border-line-soft bg-paper/90 p-2.5 print:hidden"
                        data-testid={`inline-note-editor-${item.id}`}
                        data-inline-note-editor="true"
                      >
                        <Textarea
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.preventDefault();
                              setEditingNoteId(null);
                              setNoteDraft("");
                            } else if (
                              e.key === "Enter" &&
                              !e.shiftKey &&
                              !e.nativeEvent.isComposing
                            ) {
                              e.preventDefault();
                              void handleSendNoteSubmit(item);
                            }
                          }}
                          placeholder={`给 ${activeChild.displayName} 写一句具体肯定（回车快速发送）`}
                          aria-label={`给 ${activeChild.displayName} 写鼓励便签`}
                          rows={2}
                          maxLength={200}
                          autoFocus
                          className="min-h-14 resize-none bg-paper text-xs"
                        />
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-ink-muted">{noteDraft.length}/200</span>
                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs"
                              onClick={() => {
                                setEditingNoteId(null);
                                setNoteDraft("");
                              }}
                            >
                              取消
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              className="h-7 px-2.5 text-xs"
                              disabled={sendingId === `${item.id}-heart`}
                              onClick={() => void handleSendNoteSubmit(item)}
                            >
                              <Heart className="size-3.5" />
                              <span>{sendingId === `${item.id}-heart` ? "贴纸中..." : "贴到书桌"}</span>
                            </Button>
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </StickyNoteFooter>
                </StickyNote>
                </div>
              );
            })}
          </div>
        )}
      </Paper>

      {/* 待回执通知与快捷直达卡 + 近期伴学时间轴 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <IndexCard
            seed="parent-notices-entry-card"
            hole
            className="flex h-full flex-col justify-between"
            data-testid="parent-overview-notices-card"
          >
            {unreadAnnouncements.length > 0 ? (
              <>
                <IndexCardHeader>
                  <IndexCardTitle className="flex flex-wrap items-center justify-between gap-2 font-hand text-xl font-bold text-ink">
                    <span className="flex items-center gap-2">
                      <Bell className="size-5 text-marker" />
                      <span>待回执通知</span>
                      <Badge variant="secondary" data-testid="parent-overview-unread-count">
                        {unreadAnnouncements.length} 条未读
                      </Badge>
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      className="h-7 px-2.5 text-xs print:hidden"
                      data-testid="parent-overview-ack-all-btn"
                      disabled={batchAckingNotices}
                      onClick={() => void handleAckAllNotices()}
                    >
                      <CheckCheck className="size-3.5" />
                      <span>{batchAckingNotices ? "确认中..." : "一键全部确认已读"}</span>
                    </Button>
                  </IndexCardTitle>
                </IndexCardHeader>
                <IndexCardContent className="space-y-2.5">
                  {unreadAnnouncements.slice(0, 3).map((ann) => (
                    <Paper
                      key={ann.id}
                      stock="slip"
                      seed={`ov-notice-${ann.id}`}
                      className="space-y-1.5 p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {ann.isPinned ? (
                              <Badge variant="default" className="gap-0.5 px-1.5 py-0 text-xs">
                                <Pin className="size-3" />
                                <span>置顶</span>
                              </Badge>
                            ) : null}
                            <p className="truncate font-hand text-sm font-bold text-ink">
                              {ann.titleZh}
                            </p>
                          </div>
                          <p className="line-clamp-2 text-xs leading-relaxed text-ink-soft">
                            {ann.bodyZh}
                          </p>
                          <p className="text-xs text-ink-muted">
                            {formatParentDate(ann.publishedAt)}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 shrink-0 px-2 text-xs print:hidden"
                          data-testid={`parent-overview-ack-${ann.id}`}
                          disabled={ackingNoticeId === ann.id || batchAckingNotices}
                          onClick={() => void handleAckSingleNotice(ann.id)}
                        >
                          <CheckCircle2 className="size-3.5 text-green" />
                          <span>{ackingNoticeId === ann.id ? "提交中" : "确认已读"}</span>
                        </Button>
                      </div>
                    </Paper>
                  ))}
                  {unreadAnnouncements.length > 3 ? (
                    <p className="text-xs text-ink-muted">
                      还有 {unreadAnnouncements.length - 3} 条待回执通知，可点击下方查看全部。
                    </p>
                  ) : null}
                </IndexCardContent>
                <IndexCardFooter className="flex flex-wrap items-center justify-between gap-2 print:hidden">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => onNavigateTab("timetable")}
                  >
                    <span>查看全部通知</span>
                    <ArrowRight className="size-3.5" />
                  </Button>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-xs"
                      onClick={() => onNavigateTab("weekly-report")}
                    >
                      成长周报
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-xs"
                      onClick={() => onNavigateTab("messages")}
                    >
                      联系班主任
                    </Button>
                  </div>
                </IndexCardFooter>
              </>
            ) : (
              <>
                <IndexCardHeader>
                  <IndexCardTitle className="flex items-center justify-between gap-2 font-hand text-xl font-bold text-ink">
                    <span className="flex items-center gap-2">
                      <CheckCircle2 className="size-5 text-green" />
                      <span>家校通知与伴学直达</span>
                    </span>
                    <Stamp
                      text="ALL CLEAR"
                      shape="rect"
                      ink="green"
                      w={86}
                      h={26}
                      tilt={-2}
                      seed="notices-all-clear-stamp"
                    />
                  </IndexCardTitle>
                </IndexCardHeader>
                <IndexCardContent
                  className="space-y-3 text-sm leading-relaxed text-ink-soft"
                  data-testid="parent-overview-notices-all-clear"
                >
                  <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-3">
                    <p className="font-hand text-base font-bold text-ink">暂无待回执通知</p>
                    <p className="mt-1 text-xs text-ink-muted">
                      学校与班级通知已全部确认，家校同步平稳安心。
                    </p>
                  </div>
                  <p className="text-xs text-ink-muted">
                    随时可翻阅{" "}
                    <span className="font-bold text-ink">{activeChild.displayName}</span>{" "}
                    的本周成长周报与家庭对话开场白，或直接给班主任留言沟通。
                  </p>
                </IndexCardContent>
                <IndexCardFooter className="flex flex-wrap items-center justify-between gap-2 print:hidden">
                  <Button type="button" size="sm" onClick={() => onNavigateTab("weekly-report")}>
                    <span>翻开本周成长周报</span>
                    <ArrowRight className="size-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onNavigateTab("messages")}
                  >
                    给班主任写信
                  </Button>
                </IndexCardFooter>
              </>
            )}
          </IndexCard>
        </div>

        <div className="lg:col-span-7">
          <Paper stock="paper" seed="parent-timeline-sheet" className="h-full space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-hand text-xl font-bold text-ink">近期伴学时间轴</h3>
              <Badge variant="outline">{timeline.length} 条动态</Badge>
            </div>

            {timeline.length === 0 ? (
              <p className="text-sm text-ink-muted">
                近期家校动态平稳有序，新的作业反馈、课堂表扬与班级公告将按时间汇聚于此。
              </p>
            ) : (
              <div className="space-y-3">
                {timeline.map((ev) => (
                  <Paper
                    key={ev.id}
                    stock="slip"
                    seed={`p-tl-${ev.id}`}
                    className="flex flex-wrap items-start justify-between gap-2 p-3.5"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-hand text-base font-bold text-ink">
                          {ev.titleZh}
                        </span>
                        {ev.badgeZh ? <Badge variant="secondary">{ev.badgeZh}</Badge> : null}
                      </div>
                      <p className="text-sm text-ink-soft">{ev.detailZh}</p>
                    </div>
                    <span className="shrink-0 text-xs text-ink-muted">
                      {formatParentDate(ev.timestamp)}
                    </span>
                  </Paper>
                ))}
              </div>
            )}
          </Paper>
        </div>
      </div>
    </div>
  );
}
