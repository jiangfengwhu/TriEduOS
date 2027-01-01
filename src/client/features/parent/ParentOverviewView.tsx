import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Award,
  Bell,
  BookOpen,
  BookOpenCheck,
  CalendarClock,
  CalendarDays,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock,
  Flower2,
  HandHeart,
  Heart,
  List,
  MessageCircleHeart,
  MessageSquare,
  Printer,
  RefreshCw,
  RotateCcw,
  ShoppingBag,
  Sparkles,
  Wrench,
} from "lucide-react";
import type {
  AnnouncementItem,
  ClassroomHighlightItem,
  EncouragementReactionType,
  LinkedChildSummary,
  ParentChildAssignmentItem,
  ParentChildHubResponse,
  WorkspaceDashboardResponse,
} from "@shared/types";
import {
  buildStorageDownloadUrl,
  fetchMyFamilyAIPacks,
  sendParentEncouragement,
} from "@/api";
import { useI18n } from "@/core";
import { requestOpenFamilyAIPackDialog } from "@/features/agent/FamilyAIPackDialog";
import { useGlobalAssistantActions } from "@/features/agent/GlobalAssistantContext";
import { PrintableWorksheetDialog } from "@/features/shared/PrintableWorksheetDialog";
import {
  AssignmentDeadlineCalendar,
  type CalendarAssignmentItem,
} from "@/features/shared/AssignmentDeadlineCalendar";
import { ReadAloudButton } from "@/features/shared/ReadAloudButton";
import { VoiceAudioBubble } from "@/features/shared/VoiceAudioBubble";
import { WorksheetBackfillDialog } from "@/features/shared/WorksheetBackfillDialog";
import {
  fetchParentChildMistakesApi,
  mistakeItemToWorksheetSnapshot,
  type PrintWorksheetBatchRecord,
  type PrintWorksheetItemSnapshot,
} from "@/lib/paper-scan-worksheet-api";
import {
  buildHomeworkTutoringContext,
  buildTodayCompanionSummary,
  groupAndFilterAssignments,
  isAssignmentOverdue,
  scopeParentHubForChild,
} from "@/lib/parent-hub";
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
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Seal } from "@/components/ui/seal";
import { getScrollBehavior } from "@/lib/scroll-behavior";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import { Textarea } from "@/components/ui/textarea";
import { formatShortMonthDayTime } from "@/lib/datetime";
import { formatTimetablePeriod, formatTimetableSubject } from "@/lib/timetable-format";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import {
  ParentNoticeAckCardList,
  ParentReadonlyTextbooksDrawer,
  relationshipLabel,
  useParentNoticeAck,
  type ParentTabId,
} from "./shared";
import type { ParentMessagesSection } from "./ParentMessagesView";
import type { ParentTimetableSection } from "./ParentTimetableNoticesView";
import {
  useParentViewAssistantContext,
  type ParentViewAssistantContextInput,
} from "./useParentViewAssistantContext";

export interface ParentOverviewViewProps {
  workspace: WorkspaceDashboardResponse | null;
  activeChild: LinkedChildSummary;
  hub: ParentChildHubResponse | null;
  hubError?: string | null;
  onRetryHub?: () => void;
  onNavigateTab: (tab: ParentTabId) => void;
  onNavigateTimetableSection?: (
    section: ParentTimetableSection,
    options?: { openLeaveDialog?: boolean },
  ) => void;
  onNavigateMessagesSection?: (section: ParentMessagesSection) => void;
  onAskTeacherAboutHomework?: (assignment: ParentChildAssignmentItem) => void;
  onOpenSubjectTools?: () => void;
  onRefreshChildHub?: () => void;
  sharedAckedNoticeIds?: Record<string, boolean>;
  onMarkAckedNoticeIds?: (ids: string[]) => void;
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
  onNavigateTimetableSection,
  onNavigateMessagesSection,
  onAskTeacherAboutHomework,
  onOpenSubjectTools,
  onRefreshChildHub,
  sharedAckedNoticeIds,
  onMarkAckedNoticeIds,
  notificationFocus,
  onClearNotificationFocus,
}: ParentOverviewViewProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const { setViewContext, openWithPrompt } = useGlobalAssistantActions();
  const { guardWrite } = useRoleSandboxWriteGuard("家长");
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [optimisticReactions, setOptimisticReactions] = useState<
    Record<string, { flower: number; clap: number; heart: number; note?: string }>
  >({});
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [highlightedAssignmentId, setHighlightedAssignmentId] = useState<string | null>(null);
  const [highlightedHighlightId, setHighlightedHighlightId] = useState<string | null>(null);
  const [selectedSubject, setSelectedSubject] = useState<string>("all");
  const [homeworkViewMode, setHomeworkViewMode] = useState<"list" | "calendar">("list");
  const [showCompletedAssignments, setShowCompletedAssignments] = useState(false);
  const [textbooksDrawerOpen, setTextbooksDrawerOpen] = useState(false);
  const [textbooksSubjectHint, setTextbooksSubjectHint] = useState<string | null>(null);
  const [familyAIPackRemainingTokens, setFamilyAIPackRemainingTokens] = useState<number | null>(
    null,
  );
  const [worksheetDialogOpen, setWorksheetDialogOpen] = useState(false);
  const [loadingChildMistakes, setLoadingChildMistakes] = useState(false);
  const [childMistakeItems, setChildMistakeItems] = useState<PrintWorksheetItemSnapshot[]>([]);
  const [backfillDialogOpen, setBackfillDialogOpen] = useState(false);
  const [activeBackfillBatch, setActiveBackfillBatch] = useState<PrintWorksheetBatchRecord | null>(
    null,
  );
  const assignmentRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const highlightRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    setSendingId(null);
    setOptimisticReactions({});
    setEditingNoteId(null);
    setNoteDraft("");
    setHighlightedAssignmentId(null);
    setHighlightedHighlightId(null);
    setSelectedSubject("all");
    setShowCompletedAssignments(false);
    setTextbooksDrawerOpen(false);
    setTextbooksSubjectHint(null);
    setWorksheetDialogOpen(false);
    setChildMistakeItems([]);
    setBackfillDialogOpen(false);
    setActiveBackfillBatch(null);
    setViewContext(null);
    return () => {
      setViewContext(null);
    };
  }, [activeChild.studentId, setViewContext]);

  useEffect(() => {
    let cancelled = false;
    fetchMyFamilyAIPacks()
      .then((res) => {
        if (cancelled) return;
        const remaining = (res.packs ?? [])
          .filter((pack) => pack.status === "active")
          .reduce((sum, pack) => sum + Math.max(0, pack.remainingTokens ?? 0), 0);
        setFamilyAIPackRemainingTokens(remaining);
      })
      .catch(() => {
        // 离线或未开通时保持轻量默认提示
      });
    return () => {
      cancelled = true;
    };
  }, [activeChild.studentId]);

  const scopedHub = useMemo(
    () => scopeParentHubForChild(hub, activeChild.studentId),
    [activeChild.studentId, hub],
  );

  const todaySummary = useMemo(
    () => (scopedHub ? buildTodayCompanionSummary(scopedHub) : null),
    [scopedHub],
  );

  const groupedAssignments = useMemo(
    () => groupAndFilterAssignments(scopedHub?.assignments ?? [], selectedSubject),
    [scopedHub?.assignments, selectedSubject],
  );

  const parentCalendarItems = useMemo<CalendarAssignmentItem[]>(() => {
    const items = scopedHub?.assignments ?? [];
    return items
      .filter((a) => Boolean(a.effectiveDueAt || a.dueAt))
      .map((a) => {
        const effectiveDue = a.effectiveDueAt || a.dueAt;
        const isCompleted = a.submissionStatus === "submitted" || a.submissionStatus === "graded";
        const statusMap: Record<string, { zh: string; en: string }> = {
          pending: { zh: "待完成", en: "Pending" },
          returned: { zh: "退回订正", en: "Returned" },
          submitted: { zh: "已提交", en: "Submitted" },
          graded: { zh: "已批改", en: "Graded" },
        };
        const labels = statusMap[a.submissionStatus] ?? { zh: a.submissionStatus, en: a.submissionStatus };
        return {
          id: a.id,
          titleZh: a.titleZh || a.titleEn,
          titleEn: a.titleEn,
          subject: a.className || "学科",
          className: a.className,
          dueAt: effectiveDue,
          status: a.submissionStatus,
          statusLabelZh: labels.zh,
          statusLabelEn: labels.en,
          isCompleted,
          isOverdue: !isCompleted && isAssignmentOverdue(a),
          scoreLabel:
            a.submissionStatus === "graded" && !a.gradePendingRelease && a.score != null
              ? `${a.score}/${a.maxScore}`
              : undefined,
        };
      });
  }, [scopedHub?.assignments]);

  const handleOpenHomeworkTutoring = useCallback(
    (asg: ParentChildAssignmentItem) => {
      const { prompt, entity } = buildHomeworkTutoringContext(
        asg,
        activeChild.displayName,
        locale,
      );
      const classId = scopedHub?.enrolledClasses?.[0]?.id;
      setViewContext({
        ...(classId ? { classId } : {}),
        classNameLabel: activeChild.className || undefined,
        entities: [
          {
            type: "student",
            id: activeChild.studentId,
            label: activeChild.displayName,
            sublabel: activeChild.className || relationshipLabel(activeChild.relationship),
          },
          entity,
        ],
        contextSummary: `当前伴学子女：${activeChild.displayName} · 聚焦作业：《${entity.label}》（${entity.sublabel ?? ""}）`,
      });
      openWithPrompt(prompt, { autoSend: false });
    },
    [
      activeChild.className,
      activeChild.displayName,
      activeChild.relationship,
      activeChild.studentId,
      locale,
      openWithPrompt,
      scopedHub?.enrolledClasses,
      setViewContext,
    ],
  );

  const highlights: ClassroomHighlightItem[] = useMemo(() => {
    return scopedHub?.classroomHighlights?.items ?? [];
  }, [scopedHub?.classroomHighlights?.items]);

  const announcements: AnnouncementItem[] = useMemo(() => {
    return scopedHub?.announcements ?? [];
  }, [scopedHub?.announcements]);

  const {
    ackingNoticeId,
    batchAckingNotices,
    unreadAnnouncements,
    isAnnouncementAcked,
    handleAckSingleNotice,
    handleAckAllNotices,
  } = useParentNoticeAck({
    studentId: activeChild.studentId,
    announcements,
    guardWrite,
    onRefreshChildHub,
    sharedAckedIds: sharedAckedNoticeIds,
    onMarkAckedIds: onMarkAckedNoticeIds,
  });

  const overviewAssistantInput = useMemo<ParentViewAssistantContextInput>(
    () => ({
      view: "overview",
      child: {
        studentId: activeChild.studentId,
        displayName: activeChild.displayName,
        className: activeChild.className,
        relationshipLabel: relationshipLabel(activeChild.relationship),
      },
      classId: scopedHub?.enrolledClasses?.[0]?.id ?? null,
      classNameLabel: scopedHub?.enrolledClasses?.[0]?.className || activeChild.className || null,
      unreadAnnouncements: unreadAnnouncements.slice(0, 3).map((ann) => ({
        id: ann.id,
        title: ann.titleZh || ann.titleEn || "班级通知",
        isPinned: ann.isPinned,
      })),
      attendanceRate: scopedHub?.attendanceSummary?.rate ?? null,
      attendanceTotal: scopedHub?.attendanceSummary?.total ?? 0,
      attendancePresent: scopedHub?.attendanceSummary?.present ?? 0,
      attendanceLate: scopedHub?.attendanceSummary?.late ?? 0,
      attendanceAbsent: scopedHub?.attendanceSummary?.absent ?? 0,
      assignmentTotal: scopedHub?.assignmentSummary?.total ?? 0,
      assignmentCompleted: scopedHub?.assignmentSummary?.completed ?? 0,
      assignmentPendingCount: scopedHub?.assignmentSummary?.pending ?? 0,
      pendingAssignments: [...groupedAssignments.returned, ...groupedAssignments.pendingAndOverdue]
        .slice(0, 2)
        .map((asg) => ({
          id: asg.id,
          title: asg.titleZh || asg.titleEn,
          className: asg.className,
          status: asg.submissionStatus,
        })),
    }),
    [
      activeChild.className,
      activeChild.displayName,
      activeChild.relationship,
      activeChild.studentId,
      groupedAssignments.pendingAndOverdue,
      groupedAssignments.returned,
      scopedHub?.assignmentSummary?.completed,
      scopedHub?.assignmentSummary?.pending,
      scopedHub?.assignmentSummary?.total,
      scopedHub?.attendanceSummary?.absent,
      scopedHub?.attendanceSummary?.late,
      scopedHub?.attendanceSummary?.present,
      scopedHub?.attendanceSummary?.rate,
      scopedHub?.attendanceSummary?.total,
      scopedHub?.enrolledClasses,
      unreadAnnouncements,
    ],
  );
  useParentViewAssistantContext(overviewAssistantInput);

  const navigateToTimetableSection = useCallback(
    (section: ParentTimetableSection, options?: { openLeaveDialog?: boolean }) => {
      if (onNavigateTimetableSection) {
        onNavigateTimetableSection(section, options);
      } else {
        onNavigateTab("timetable");
      }
    },
    [onNavigateTab, onNavigateTimetableSection],
  );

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

    const matchedAssignment = (scopedHub.assignments ?? []).find((asg) => asg.id === targetId);
    if (matchedAssignment) {
      setSelectedSubject("all");
      if (
        matchedAssignment.submissionStatus === "submitted" ||
        matchedAssignment.submissionStatus === "graded"
      ) {
        setShowCompletedAssignments(true);
      }
      setHighlightedAssignmentId(targetId);
      setHighlightedHighlightId(null);

      const scrollTarget = () => {
        const node = assignmentRefs.current[targetId];
        if (node && typeof node.scrollIntoView === "function") {
          node.scrollIntoView({ behavior: getScrollBehavior(node), block: "center" });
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
          node.scrollIntoView({ behavior: getScrollBehavior(node), block: "center" });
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

  const handleOpenChildMistakeWorksheet = async () => {
    setLoadingChildMistakes(true);
    try {
      const res = await fetchParentChildMistakesApi(activeChild.studentId, { limit: 30 });
      const unmastered = (res.mistakes ?? []).filter((m) => m.masteryStatus !== "mastered");
      const source = unmastered.length > 0 ? unmastered : res.mistakes ?? [];
      setChildMistakeItems(source.map(mistakeItemToWorksheetSnapshot));
      setWorksheetDialogOpen(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载孩子近期错题失败，请稍后重试");
    } finally {
      setLoadingChildMistakes(false);
    }
  };

  const handleOpenTextbooksDrawer = (subjectHint?: string | null) => {
    setTextbooksSubjectHint(subjectHint?.trim() || null);
    setTextbooksDrawerOpen(true);
  };

  return (
    <div className="@container flex flex-col gap-6" data-parent-view="overview">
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

      {/* 顶部素纸欢迎纸眉 */}
      <Paper stock="paper" rules="none" seed={`parent-hero-${activeChild.studentId}`} className="p-3.5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 sm:gap-4">
          <div className="space-y-1 sm:space-y-1.5">
            <p className="text-xs text-ink-muted sm:text-sm">
              {workspace?.school.name ?? "三元示范学校"} ·{" "}
              {relationshipLabel(activeChild.relationship)}的伴学手账
            </p>
            <h2 className="font-hand text-xl font-bold text-ink sm:text-3xl">
              {workspace?.currentUser.displayName ?? "家长"}，看看{" "}
              <Highlight
                tone="yellow"
                cover="under"
                seed="parent-child-name-hi"
                className="whitespace-nowrap"
              >
                {activeChild.displayName}
              </Highlight>{" "}
              这周的闪光足迹
            </h2>
            <p className="text-xs text-ink-soft sm:text-sm">
              {activeChild.className || "所在班级"} · 专注记录日常进步、习惯养成与课堂高光时刻
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {onOpenSubjectTools ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="parent-overview-subject-tools-btn"
                className="h-8 gap-1.5 rounded-full border-line-soft bg-paper-shade/50 px-3 text-xs text-ink print:hidden"
                onClick={onOpenSubjectTools}
              >
                <Wrench className="size-3.5 text-ink-you" />
                <span>学科互动教具</span>
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="parent-overview-ai-quota-badge"
              className="h-8 gap-1.5 rounded-full border-line-soft bg-paper-shade/50 px-3 text-xs text-ink print:hidden"
              onClick={() => requestOpenFamilyAIPackDialog({ studentId: activeChild.studentId })}
            >
              <ShoppingBag className="size-3.5 text-ink-you" />
              <span className="ll-num tabular-nums">
                {familyAIPackRemainingTokens !== null && familyAIPackRemainingTokens > 0
                  ? `家庭 AI 余额 ${familyAIPackRemainingTokens.toLocaleString()}`
                  : "家庭 AI 额度与加量包"}
              </span>
            </Button>
            <div className="hidden items-center gap-2.5 sm:flex">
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
        </div>
      </Paper>

      {/* 今日伴学一屏看：今日课表与放学时间、今日考勤、以及按紧急度分组的作业伴学清单 */}
      {todaySummary ? (
        <Paper
          stock="paper"
          rules="none"
          seed={`parent-today-companion-${activeChild.studentId}`}
          data-testid="parent-today-companion-section"
          className="space-y-5 p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <h3 className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
                <CalendarClock className="size-5 text-green" />
                <span>今日伴学一屏看</span>
              </h3>
              <p className="ll-num text-xs tabular-nums text-ink-muted">
                {todaySummary.todayDateKey} · 掌握今日行程、出勤与晚间作业优先顺序
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {todaySummary.schoolEndTime ? (
                <Badge
                  variant="secondary"
                  disableInk
                  data-testid="parent-today-school-end-time"
                  className="ll-num gap-1 whitespace-nowrap tabular-nums"
                >
                  <Clock className="size-3.5 text-green" />
                  <span>预计放学 {todaySummary.schoolEndTime}</span>
                </Badge>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disableInk
                className="min-h-10 px-3 text-xs sm:min-h-0 sm:h-7 sm:px-2.5 print:hidden"
                data-testid="parent-today-full-timetable-btn"
                onClick={() => navigateToTimetableSection("schedule")}
              >
                <CalendarDays className="size-3.5" />
                <span>查看完整周课表</span>
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 @[760px]:grid-cols-12">
            {/* 左栏：今日考勤与作业紧急度摘要 + 今日课表预览 */}
            <div className="space-y-4 @[760px]:col-span-5">
              <IndexCard
                seed={`parent-today-schedule-${activeChild.studentId}`}
                rules="none"
                hole
                className="min-h-0 max-w-none space-y-3"
                data-testid="parent-today-schedule-card"
              >
                <IndexCardHeader>
                  <IndexCardTitle className="flex flex-wrap items-center justify-between gap-2 text-sm font-bold text-ink">
                    <span>今日考勤与行程</span>
                    {todaySummary.todayAttendance ? (
                      <Badge
                        variant={
                          todaySummary.todayAttendance.status === "absent" ||
                          todaySummary.todayAttendance.status === "late"
                            ? "outline"
                            : "secondary"
                        }
                        disableInk
                        data-testid="parent-today-attendance-badge"
                        className={
                          todaySummary.todayAttendance.status === "absent" ||
                          todaySummary.todayAttendance.status === "late"
                            ? "border-marker text-xs text-marker"
                            : "text-xs text-green"
                        }
                      >
                        {todaySummary.todayAttendance.status === "absent"
                          ? "今日缺勤提醒"
                          : todaySummary.todayAttendance.status === "late"
                            ? "今日迟到提醒"
                            : todaySummary.todayAttendance.status === "excused"
                              ? "今日已请假"
                              : "今日出勤平稳"}
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        disableInk
                        data-testid="parent-today-attendance-badge"
                        className="text-xs text-ink-muted"
                      >
                        今日出勤平稳
                      </Badge>
                    )}
                  </IndexCardTitle>
                </IndexCardHeader>
                <IndexCardContent className="space-y-3">
                  {todaySummary.todayAttendanceAnomalies.length > 0 ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-marker/40 bg-paper-shade/50 px-3 py-2 text-xs text-ink-soft">
                      <span>
                        今日记录有{" "}
                        <strong className="text-ink">
                          {todaySummary.todayAttendanceAnomalies.length}
                        </strong>{" "}
                        条考勤异常，可补办请假说明
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="min-h-10 px-3 sm:min-h-0 sm:h-6 sm:px-2"
                        data-testid="parent-today-attendance-leave-btn"
                        onClick={() =>
                          navigateToTimetableSection("schedule", { openLeaveDialog: true })
                        }
                      >
                        补办请假
                      </Button>
                    </div>
                  ) : null}

                  {/* 作业紧急度紧凑计数徽章 */}
                  <div
                    className="flex flex-wrap items-center gap-1.5"
                    data-testid="parent-today-homework-counts"
                  >
                    <Badge
                      variant={todaySummary.overdueCount > 0 ? "secondary" : "outline"}
                      disableInk
                      className="ll-num text-xs tabular-nums"
                    >
                      已逾期 {todaySummary.overdueCount}
                    </Badge>
                    <Badge variant="outline" disableInk className="ll-num text-xs tabular-nums">
                      今日截止 {todaySummary.dueTodayCount}
                    </Badge>
                    <Badge
                      variant={todaySummary.returnedCount > 0 ? "secondary" : "outline"}
                      disableInk
                      className="ll-num text-xs tabular-nums"
                    >
                      待订正 {todaySummary.returnedCount}
                    </Badge>
                    <Badge variant="outline" disableInk className="ll-num text-xs tabular-nums">
                      待提交 {todaySummary.pendingCount}
                    </Badge>
                  </div>

                  <Separator disableInk />

                  {/* 今日课表列表 */}
                  {todaySummary.todaySlots.length === 0 ? (
                    <div
                      className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 p-3 text-xs text-ink-muted"
                      data-testid="parent-today-timetable-empty"
                    >
                      <p>今日暂无安排课程，可陪伴孩子轻松阅读或安排户外放松。</p>
                    </div>
                  ) : (
                    <ul className="space-y-2" data-testid="parent-today-timetable-list">
                      {todaySummary.todaySlots.map((slot) => (
                        <li
                          key={slot.id}
                          data-testid={`parent-today-slot-${slot.id}`}
                          data-cancelled={slot.isCancelled ? "true" : "false"}
                          className={`flex items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper px-3 py-2 text-xs ${
                            slot.isCancelled ? "opacity-60" : ""
                          }`}
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`font-hand text-sm font-bold ${
                                  slot.isCancelled ? "text-ink-muted line-through" : "text-ink"
                                }`}
                              >
                                {formatTimetableSubject(slot.subject, locale)}
                              </span>
                              {slot.isCancelled ? (
                                <Badge variant="outline" disableInk className="px-1.5 py-0 text-xs">
                                  停课
                                </Badge>
                              ) : slot.overrideType ? (
                                <Badge
                                  variant="secondary"
                                  disableInk
                                  className="px-1.5 py-0 text-xs text-marker"
                                >
                                  {slot.overrideType === "substitute" ? "代课" : "调课"}
                                </Badge>
                              ) : null}
                            </div>
                            <p className="truncate text-ink-muted">
                              {formatTimetablePeriod(slot.periodLabel, locale)}
                              {slot.room ? ` · ${slot.room}` : ""}
                            </p>
                          </div>
                          <span className="ll-num shrink-0 whitespace-nowrap tabular-nums text-ink-soft">
                            {slot.startTime}-{slot.endTime}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </IndexCardContent>
                <IndexCardFooter
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft/70 pt-3 text-xs text-ink-muted print:hidden"
                  data-testid="parent-mistake-worksheet-card"
                >
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="min-h-10 px-3 sm:min-h-0 sm:h-6 sm:px-2"
                    disabled={loadingChildMistakes}
                    data-testid="parent-print-mistakes-worksheet-btn"
                    onClick={() => void handleOpenChildMistakeWorksheet()}
                  >
                    <Printer className="size-3.5 text-marker" />
                    <span>{loadingChildMistakes ? "整理中..." : "打印错题巩固卷"}</span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="min-h-10 px-3 sm:min-h-0 sm:h-6 sm:px-2"
                    data-testid="parent-backfill-worksheet-btn"
                    onClick={() => setBackfillDialogOpen(true)}
                  >
                    <ClipboardCheck className="size-3.5 text-green" />
                    <span>登记纸面重做</span>
                  </Button>
                </IndexCardFooter>
              </IndexCard>
            </div>

            {/* 右栏：作业伴学清单（学科筛选 + 待办逾期 / 退回待订正 / 已完成 + AI 伴学辅导） */}
            <div className="space-y-4 @[760px]:col-span-7" data-testid="parent-homework-companion-list">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h4 className="flex items-center gap-1.5 font-hand text-lg font-bold text-ink">
                    <BookOpenCheck className="size-4 text-ink-you" />
                    <span>作业伴学清单</span>
                  </h4>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disableInk
                    data-testid="parent-homework-open-textbook-drawer"
                    className="h-6 px-2 text-xs text-ink-muted hover:text-ink print:hidden"
                    onClick={() => handleOpenTextbooksDrawer(null)}
                  >
                    <BookOpen className="size-3.5 text-ink-you" />
                    <span>核对课本</span>
                  </Button>
                  <div className="inline-flex rounded-md border border-line bg-paper-shade/40 p-0.5 print:hidden">
                    <Button
                      type="button"
                      size="xs"
                      disableInk
                      variant={homeworkViewMode === "list" ? "default" : "ghost"}
                      data-testid="parent-homework-mode-list"
                      onClick={() => setHomeworkViewMode("list")}
                    >
                      <List className="size-3.5" />
                      <span>列表</span>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      disableInk
                      variant={homeworkViewMode === "calendar" ? "default" : "ghost"}
                      data-testid="parent-homework-mode-calendar"
                      onClick={() => setHomeworkViewMode("calendar")}
                    >
                      <CalendarDays className="size-3.5" />
                      <span>日历与待办</span>
                    </Button>
                  </div>
                </div>

                {/* 学科筛选胶囊 */}
                {homeworkViewMode === "list" && groupedAssignments.subjects.length > 0 ? (
                  <ScrollCueContainer
                    direction="horizontal"
                    className="max-w-full"
                    viewportClassName="flex items-center gap-1.5 pb-0.5"
                    role="group"
                    aria-label="按学科筛选作业"
                    data-testid="parent-homework-subject-filters"
                  >
                    <Button
                      type="button"
                      size="xs"
                      disableInk
                      variant={selectedSubject === "all" ? "default" : "outline"}
                      data-testid="parent-homework-filter-all"
                      aria-pressed={selectedSubject === "all"}
                      className="shrink-0 whitespace-nowrap"
                      onClick={() => setSelectedSubject("all")}
                    >
                      全部学科
                    </Button>
                    {groupedAssignments.subjects.map((sub) => (
                      <Button
                        key={sub.key}
                        type="button"
                        size="xs"
                        disableInk
                        variant={selectedSubject === sub.key ? "default" : "outline"}
                        data-testid={`parent-homework-filter-${sub.key}`}
                        aria-pressed={selectedSubject === sub.key}
                        className="shrink-0 whitespace-nowrap"
                        onClick={() => setSelectedSubject(sub.key)}
                      >
                        <span>{sub.labelZh}</span>
                        <span className="ll-num tabular-nums opacity-75">({sub.count})</span>
                      </Button>
                    ))}
                  </ScrollCueContainer>
                ) : null}
              </div>

              {homeworkViewMode === "calendar" ? (
                <AssignmentDeadlineCalendar
                  items={parentCalendarItems}
                  role="parent"
                  calendarTitle={`${activeChild.displayName} 的作业截止日历`}
                />
              ) : groupedAssignments.pendingAndOverdue.length === 0 &&
              groupedAssignments.returned.length === 0 &&
              groupedAssignments.completed.length === 0 ? (
                <Paper stock="slip" seed="parent-homework-empty" className="p-4 text-center">
                  <p className="font-hand text-base font-bold text-ink">
                    当前学科暂无待办作业，节奏保持得很稳！
                  </p>
                  <p className="mt-1 text-xs text-ink-muted">
                    新布置的课后作业与老师退回订正提醒会自动按优先级整理在这里。
                  </p>
                </Paper>
              ) : (
                <div className="space-y-4">
                  {/* 1. 待办与逾期 */}
                  {groupedAssignments.pendingAndOverdue.length > 0 ? (
                    <div className="space-y-2" data-testid="parent-homework-group-pending">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-ink-soft">
                          待办与逾期（{groupedAssignments.pendingAndOverdue.length}）
                        </span>
                      </div>
                      <div className="space-y-2">
                        {groupedAssignments.pendingAndOverdue.map((asg) => {
                          const overdue = isAssignmentOverdue(asg);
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
                              <Paper
                                stock="slip"
                                seed={`p-asg-pending-${asg.id}`}
                                data-testid={`parent-homework-card-${asg.id}`}
                                className="flex flex-wrap items-start justify-between gap-3 p-3.5"
                              >
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Badge variant="outline" disableInk className="text-xs">
                                      {asg.courseNameZh || asg.className}
                                    </Badge>
                                    {overdue ? (
                                      <Badge
                                        variant="outline"
                                        disableInk
                                        className="border-marker text-xs text-marker"
                                      >
                                        已逾期 · 建议优先完成
                                      </Badge>
                                    ) : (
                                      <Badge variant="secondary" disableInk className="text-xs">
                                        待提交
                                      </Badge>
                                    )}
                                  </div>
                                  <p className="font-hand text-sm font-bold text-ink">
                                    {asg.titleZh || asg.titleEn}
                                  </p>
                                  <p className="ll-num flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-ink-muted">
                                    <span>
                                      截止：{formatShortMonthDayTime(asg.effectiveDueAt || asg.dueAt, "近期")}
                                    </span>
                                    {asg.isExtended ? (
                                      <Badge
                                        variant="outline"
                                        disableInk
                                        data-testid={`parent-assignment-extended-badge-${asg.id}`}
                                        className="border-ink-you/50 bg-ink-you/10 px-1.5 py-0 text-xs text-ink-you"
                                        title={
                                          asg.originalDueAt
                                            ? `原截止：${formatShortMonthDayTime(asg.originalDueAt)}${asg.extensionReason ? ` · ${asg.extensionReason}` : ""}`
                                            : asg.extensionReason || "老师已延期"
                                        }
                                      >
                                        已延期
                                      </Badge>
                                    ) : null}
                                  </p>
                                </div>
                                <div className="flex shrink-0 flex-wrap items-center gap-1.5 print:hidden">
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost"
                                    disableInk
                                    data-testid={`parent-homework-textbook-${asg.id}`}
                                    className="shrink-0 whitespace-nowrap text-ink-muted hover:text-ink"
                                    onClick={() =>
                                      handleOpenTextbooksDrawer(asg.courseNameZh || asg.className)
                                    }
                                  >
                                    <BookOpen className="size-3.5 text-ink-you" />
                                    <span>课本</span>
                                  </Button>
                                  {onAskTeacherAboutHomework ? (
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="ghost"
                                      disableInk
                                      data-testid={`parent-homework-ask-teacher-${asg.id}`}
                                      className="shrink-0 whitespace-nowrap text-ink-muted hover:text-ink"
                                      onClick={() => onAskTeacherAboutHomework(asg)}
                                    >
                                      <MessageSquare className="size-3.5 text-green" />
                                      <span>问任课老师</span>
                                    </Button>
                                  ) : null}
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    disableInk
                                    data-testid={`parent-homework-ai-tutor-${asg.id}`}
                                    className="shrink-0 whitespace-nowrap"
                                    onClick={() => handleOpenHomeworkTutoring(asg)}
                                  >
                                    <Sparkles className="size-3.5 text-marker" />
                                    <span>AI 伴学辅导</span>
                                  </Button>
                                </div>
                              </Paper>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}

                  {/* 2. 退回待订正 */}
                  {groupedAssignments.returned.length > 0 ? (
                    <div className="space-y-2" data-testid="parent-homework-group-returned">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1 text-xs font-bold text-ink-soft">
                          <RotateCcw className="size-3.5 text-marker" />
                          <span>退回待订正（{groupedAssignments.returned.length}）</span>
                        </span>
                      </div>
                      <div className="space-y-2">
                        {groupedAssignments.returned.map((asg) => {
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
                              <Paper
                                stock="slip"
                                seed={`p-asg-returned-${asg.id}`}
                                data-testid={`parent-homework-card-${asg.id}`}
                                className="space-y-2.5 p-3.5"
                              >
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <Badge variant="outline" disableInk className="text-xs">
                                        {asg.courseNameZh || asg.className}
                                      </Badge>
                                      <Badge
                                        variant="outline"
                                        disableInk
                                        className="border-marker text-xs text-marker"
                                      >
                                        待订正
                                      </Badge>
                                      {asg.score !== null && !asg.gradePendingRelease ? (
                                        <Badge variant="outline" disableInk className="ll-num text-xs tabular-nums">
                                          {asg.score}/{asg.maxScore}
                                        </Badge>
                                      ) : null}
                                    </div>
                                    <p className="font-hand text-sm font-bold text-ink">
                                      {asg.titleZh || asg.titleEn}
                                    </p>
                                    <p className="ll-num flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-ink-muted">
                                      <span>
                                        截止：{formatShortMonthDayTime(asg.effectiveDueAt || asg.dueAt, "近期")}
                                      </span>
                                      {asg.isExtended ? (
                                        <Badge
                                          variant="outline"
                                          disableInk
                                          data-testid={`parent-assignment-returned-extended-badge-${asg.id}`}
                                          className="border-ink-you/50 bg-ink-you/10 px-1.5 py-0 text-xs text-ink-you"
                                          title={
                                            asg.originalDueAt
                                              ? `原截止：${formatShortMonthDayTime(asg.originalDueAt)}${asg.extensionReason ? ` · ${asg.extensionReason}` : ""}`
                                              : asg.extensionReason || "老师已延期"
                                          }
                                        >
                                          已延期
                                        </Badge>
                                      ) : null}
                                    </p>
                                  </div>
                                  <div className="flex shrink-0 flex-wrap items-center gap-1.5 print:hidden">
                                    {onAskTeacherAboutHomework ? (
                                      <Button
                                        type="button"
                                        size="xs"
                                        variant="ghost"
                                        disableInk
                                        data-testid={`parent-homework-ask-teacher-${asg.id}`}
                                        className="shrink-0 whitespace-nowrap text-ink-muted hover:text-ink"
                                        onClick={() => onAskTeacherAboutHomework(asg)}
                                      >
                                        <MessageSquare className="size-3.5 text-green" />
                                        <span>问任课老师</span>
                                      </Button>
                                    ) : null}
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="outline"
                                      disableInk
                                      data-testid={`parent-homework-ai-tutor-${asg.id}`}
                                      className="shrink-0 whitespace-nowrap"
                                      onClick={() => handleOpenHomeworkTutoring(asg)}
                                    >
                                      <Sparkles className="size-3.5 text-marker" />
                                      <span>AI 伴学辅导</span>
                                    </Button>
                                  </div>
                                </div>

                                {!asg.gradePendingRelease && (asg.feedback?.trim() || asg.voiceFeedbackKey) ? (
                                  <div
                                    className="space-y-2 rounded-sm border border-line-soft bg-paper/75 px-3 py-2 text-xs text-ink-soft"
                                    data-testid={`parent-homework-feedback-${asg.id}`}
                                  >
                                    {asg.feedback?.trim() ? (
                                      <div className="flex flex-wrap items-start justify-between gap-2">
                                        <p className="min-w-0 flex-1 leading-relaxed text-ink-soft">
                                          <span className="font-bold text-ink">老师评语：</span>
                                          {asg.feedback}
                                        </p>
                                        <ReadAloudButton
                                          text={asg.feedback}
                                          label="朗读"
                                          testId={`parent-asg-feedback-tts-${asg.id}`}
                                        />
                                      </div>
                                    ) : null}
                                    {asg.voiceFeedbackKey ? (
                                      <VoiceAudioBubble
                                        src={buildStorageDownloadUrl(asg.voiceFeedbackKey, "inline")}
                                        durationSec={asg.voiceFeedbackDurationSec}
                                        label="老师语音评语"
                                        compact
                                        testId={`parent-asg-voice-feedback-${asg.id}`}
                                      />
                                    ) : null}
                                  </div>
                                ) : null}
                              </Paper>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}

                  {/* 3. 已完成（默认折叠以保护移动端首屏节奏；整合分数、文字评语、朗读与语音气泡） */}
                  {groupedAssignments.completed.length > 0 ? (
                    <div className="space-y-2" data-testid="parent-homework-group-completed">
                      <button
                        type="button"
                        aria-expanded={showCompletedAssignments}
                        data-testid="parent-homework-toggle-completed"
                        onClick={() => setShowCompletedAssignments((prev) => !prev)}
                        className="flex w-full items-center justify-between rounded-sm border border-line-soft bg-paper-shade/40 px-3 py-2 text-xs font-medium text-ink-soft transition-[background-color,transform] hover:bg-paper-shade/70 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                      >
                        <span className="flex items-center gap-1.5">
                          <CheckCircle2 className="size-3.5 text-green" />
                          <span>已完成作业（{groupedAssignments.completed.length}）</span>
                        </span>
                        {showCompletedAssignments ? (
                          <ChevronUp className="size-3.5" />
                        ) : (
                          <ChevronDown className="size-3.5" />
                        )}
                      </button>

                      {showCompletedAssignments ? (
                        <div className="space-y-2">
                          {groupedAssignments.completed.map((asg) => {
                            const isHighlighted = highlightedAssignmentId === asg.id;
                            const hasTeacherFeedback =
                              !asg.gradePendingRelease &&
                              (Boolean(asg.feedback?.trim()) || Boolean(asg.voiceFeedbackKey));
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
                                <Paper
                                  stock="slip"
                                  seed={`p-asg-done-${asg.id}`}
                                  data-testid={`parent-homework-card-${asg.id}`}
                                  className="space-y-2.5 p-3"
                                >
                                  <div className="flex flex-wrap items-start justify-between gap-3">
                                    <div className="min-w-0 flex-1 space-y-1">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <Badge variant="outline" disableInk className="text-xs">
                                          {asg.courseNameZh || asg.className}
                                        </Badge>
                                        <Badge variant="secondary" disableInk className="text-xs text-green">
                                          {asg.submissionStatus === "graded" ? "已批改" : "已提交"}
                                        </Badge>
                                        {asg.score !== null && !asg.gradePendingRelease ? (
                                          <Badge variant="outline" disableInk className="ll-num text-xs tabular-nums">
                                            {asg.score}/{asg.maxScore}
                                          </Badge>
                                        ) : null}
                                      </div>
                                      <p className="font-hand text-sm font-bold text-ink">
                                        {asg.titleZh || asg.titleEn}
                                      </p>
                                      {asg.gradedAt ? (
                                        <p className="ll-num text-xs tabular-nums text-ink-muted">
                                          批改于 {formatShortMonthDayTime(asg.gradedAt, "近期")}
                                        </p>
                                      ) : null}
                                    </div>
                                    <div className="flex shrink-0 flex-wrap items-center gap-1.5 print:hidden">
                                      {onAskTeacherAboutHomework ? (
                                        <Button
                                          type="button"
                                          size="xs"
                                          variant="ghost"
                                          disableInk
                                          data-testid={`parent-homework-ask-teacher-${asg.id}`}
                                          className="shrink-0 whitespace-nowrap text-ink-muted hover:text-ink"
                                          onClick={() => onAskTeacherAboutHomework(asg)}
                                        >
                                          <MessageSquare className="size-3.5 text-green" />
                                          <span>问任课老师</span>
                                        </Button>
                                      ) : null}
                                      <Button
                                        type="button"
                                        size="xs"
                                        variant="ghost"
                                        disableInk
                                        data-testid={`parent-homework-ai-tutor-${asg.id}`}
                                        className="shrink-0 whitespace-nowrap"
                                        onClick={() => handleOpenHomeworkTutoring(asg)}
                                      >
                                        <Sparkles className="size-3.5 text-marker" />
                                        <span>AI 伴学辅导</span>
                                      </Button>
                                    </div>
                                  </div>

                                  {hasTeacherFeedback ? (
                                    <div
                                      className="space-y-2 rounded-sm border border-line-soft bg-paper/75 px-3 py-2 text-xs text-ink-soft"
                                      data-testid={`parent-homework-feedback-${asg.id}`}
                                    >
                                      {asg.feedback?.trim() ? (
                                        <div className="flex flex-wrap items-start justify-between gap-2">
                                          <p className="min-w-0 flex-1 leading-relaxed text-ink-soft">
                                            <span className="font-bold text-ink">老师评语：</span>
                                            {asg.feedback}
                                          </p>
                                          <ReadAloudButton
                                            text={asg.feedback}
                                            label="朗读"
                                            testId={`parent-asg-feedback-tts-${asg.id}`}
                                          />
                                        </div>
                                      ) : null}
                                      {asg.voiceFeedbackKey ? (
                                        <VoiceAudioBubble
                                          src={buildStorageDownloadUrl(asg.voiceFeedbackKey, "inline")}
                                          durationSec={asg.voiceFeedbackDurationSec}
                                          label="老师语音评语"
                                          compact
                                          testId={`parent-asg-voice-feedback-${asg.id}`}
                                        />
                                      ) : null}
                                    </div>
                                  ) : null}
                                </Paper>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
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
            text={isEn ? "STAR" : "表扬"}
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
                    <Badge variant="secondary" disableInk>+{Math.abs(item.delta || 1)}</Badge>
                  </StickyNoteTitle>
                  <StickyNoteContent className="space-y-2 text-sm leading-relaxed">
                    <p>{item.comment || `${item.teacherName} 老师在课堂上表扬了 ${activeChild.displayName} 的出色表现。`}</p>
                    <p className="text-xs text-ink-muted">
                      {item.teacherName} 老师 · {item.subject || item.className} ·{" "}
                      {formatShortMonthDayTime(item.createdAt, "近期")}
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
                        disableInk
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
                        disableInk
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
                        disableInk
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

      {/* 待回执班级通知原位签收卡（有未读时呈现，全签收后自动隐藏不占屏） */}
      {unreadAnnouncements.length > 0 ? (
        <IndexCard
          seed={`parent-notices-entry-card-${activeChild.studentId}`}
          rules="none"
          hole
          className="min-h-0 max-w-none space-y-3"
          data-testid="parent-overview-notices-card"
        >
          <IndexCardHeader className="h-auto pt-4 pb-1">
            <IndexCardTitle className="flex flex-wrap items-center justify-between gap-2 font-hand text-xl font-bold text-ink">
              <span className="flex items-center gap-2">
                <Bell className="size-5 text-marker" />
                <span>待回执班级通知</span>
                <Badge variant="secondary" disableInk data-testid="parent-overview-unread-count">
                  {unreadAnnouncements.length} 条未读
                </Badge>
              </span>
              <div className="flex flex-wrap items-center gap-2 print:hidden">
                {unreadAnnouncements.length > 1 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disableInk
                    disabled={batchAckingNotices}
                    data-testid="parent-overview-ack-all-btn"
                    onClick={() => void handleAckAllNotices()}
                  >
                    <CheckCheck className="size-3.5 text-green" />
                    <span>{batchAckingNotices ? "签收中..." : "全部确认已阅"}</span>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disableInk
                  className="text-xs text-ink-muted hover:text-ink"
                  data-testid="parent-overview-go-notices-btn"
                  onClick={() =>
                    onNavigateMessagesSection
                      ? onNavigateMessagesSection("notices")
                      : onNavigateTab("messages")
                  }
                >
                  <span>查看全部通知与讨论</span>
                  <ArrowRight className="size-3.5" />
                </Button>
              </div>
            </IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent>
            <ParentNoticeAckCardList
              items={unreadAnnouncements}
              variant="compact"
              isAcked={isAnnouncementAcked}
              ackingNoticeId={ackingNoticeId}
              batchAckingNotices={batchAckingNotices}
              onAckSingle={handleAckSingleNotice}
              ackTestIdPrefix="parent-overview-ack"
              studentUserId={activeChild.studentId}
              onFormSubmitted={onRefreshChildHub}
            />
          </IndexCardContent>
        </IndexCard>
      ) : null}
      {/* 按需只读教材参考抽屉 */}
      <ParentReadonlyTextbooksDrawer
        open={textbooksDrawerOpen}
        onOpenChange={setTextbooksDrawerOpen}
        activeChild={activeChild}
        subjectHint={textbooksSubjectHint}
      />

      {/* 纸面错题巩固卷与登记双弹窗（从成长周报迁移至伴学手账错题巩固区） */}
      <PrintableWorksheetDialog
        open={worksheetDialogOpen}
        onOpenChange={setWorksheetDialogOpen}
        role="parent"
        scopeType="parent_child_mistakes"
        defaultTitle={`${activeChild.displayName?.trim() || "孩子"} · 本周错题巩固卷`}
        subtitle="题目页与家长答案解析页自动严格分页，避免孩子做题时提前看到答案。"
        studentUserId={activeChild.studentId}
        studentName={activeChild.displayName?.trim() || "孩子"}
        items={childMistakeItems}
        onOpenBackfill={(batch) => {
          setActiveBackfillBatch(batch);
          setBackfillDialogOpen(true);
        }}
      />
      <WorksheetBackfillDialog
        open={backfillDialogOpen}
        onOpenChange={setBackfillDialogOpen}
        role="parent"
        studentId={activeChild.studentId}
        studentName={activeChild.displayName}
        initialBatch={activeBackfillBatch}
      />
    </div>
  );
}
