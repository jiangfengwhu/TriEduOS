import {
  AlertCircle,
  ArrowRight,
  Award,
  BookOpen,
  Calendar,
  CalendarCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock,
  FilePlus2,
  Megaphone,
  MessageSquareHeart,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
  EncouragementTargetType,
  ParentChildAssignmentItem,
  ParentChildBehaviorResponse,
  ParentChildHubResponse,
  ParentEncouragementSummary,
  ParentTimelineEvent,
  ParentUnifiedFeedResponse,
  TimetableOverrideType,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { acknowledgeAnnouncement, fetchParentChildBehavior } from "../../lib/api";
import { formatLocalDate, formatLocalDateTime } from "../../lib/datetime";
import {
  getLocalizedErrorInfo,
  type LocalizedErrorInfo,
} from "../../lib/errors";
import { safeScrollIntoView } from "../../lib/motion";
import {
  buildTodayCompanionSummary,
  getLocalDateKey,
  groupAndFilterAssignments,
  isAssignmentOverdue,
} from "../../lib/parent-hub";
import { localizeSubjectName } from "../../lib/subject";
import { isGradePendingReleaseForViewer } from "../../lib/rubricUtils";
import { EmptyState } from "../ui/EmptyState";
import { InlineContextualAgentBar } from "../agent/InlineContextualAgentBar";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { ContentFadeIn, TimelineSkeleton } from "../ui/Skeleton";
import { TutorReviewSection } from "../tutor/TutorReviewSection";
import {
  ClassroomHighlightsCard,
  ParentEncouragementBar,
  encouragementTargetKey,
} from "./ClassroomHighlightsCard";
import { ParentUnlinkedGuard } from "./ParentUnlinkedGuard";
import type { ParentMessagingDraft } from "./ParentMessagingPanel";

interface ParentOverviewTimelinePanelProps {
  hub: ParentChildHubResponse | null;
  loading: boolean;
  hubError?: string | null;
  hubErrorCode?: string;
  hubErrorRequestId?: string;
  hasLinkedChild?: boolean;
  isTransitioning?: boolean;
  unifiedMode?: boolean;
  unifiedFeed?: ParentUnifiedFeedResponse | null;
  unifiedLoading?: boolean;
  unifiedError?: string | null;
  onRetryUnified?: () => void;
  onSelectChildFromFeed?: (studentId: string) => void;
  onRetry?: () => void;
  onChildLinked: (studentId: string) => Promise<void>;
  onContactTeacher?: (draft: ParentMessagingDraft & { studentId?: string }) => void;
  onOpenWeeklyReports?: () => void;
  onQuickLeave?: () => void;
  onAskAiForAssignment?: (asg: ParentChildAssignmentItem) => void;
  onAnnouncementAcknowledged?: (announcementId: string, acknowledgedAt: string) => void;
  focusEntityId?: string | null;
  onConsumeFocusEntity?: () => void;
  initialBehaviorData?: ParentChildBehaviorResponse | null;
}

export function ParentOverviewTimelinePanel({
  hub,
  loading,
  hubError,
  hubErrorCode,
  hubErrorRequestId,
  hasLinkedChild,
  isTransitioning = false,
  unifiedMode = false,
  unifiedFeed = null,
  unifiedLoading = false,
  unifiedError = null,
  onRetryUnified,
  onSelectChildFromFeed,
  onRetry,
  onChildLinked,
  onContactTeacher,
  onOpenWeeklyReports,
  onQuickLeave,
  onAskAiForAssignment,
  onAnnouncementAcknowledged,
  focusEntityId,
  onConsumeFocusEntity,
  initialBehaviorData,
}: ParentOverviewTimelinePanelProps) {
  const { locale, t, pick } = useI18n();
  const [timelineFilter, setTimelineFilter] = useState<
    "all" | "praise" | "attendance" | "grade" | "announcement"
  >("all");
  const [encouragementOverrides, setEncouragementOverrides] = useState<
    Record<string, ParentEncouragementSummary>
  >({});
  const [unifiedChildFilter, setUnifiedChildFilter] = useState<string>("all");
  const [expandedSubjects, setExpandedSubjects] = useState<Record<string, boolean>>({});
  const [mistakesDetailsExpanded, setMistakesDetailsExpanded] = useState(false);
  const [selectedHomeworkSubject, setSelectedHomeworkSubject] = useState<string>("all");
  const [expandedHomeworkGroups, setExpandedHomeworkGroups] = useState<{
    pending: boolean;
    returned: boolean;
    completed: boolean;
  }>({ pending: true, returned: true, completed: false });
  const [ackingId, setAckingId] = useState<string | null>(null);
  const [ackError, setAckError] = useState<string | null>(null);
  const [ackErrorInfo, setAckErrorInfo] = useState<LocalizedErrorInfo | null>(null);
  const [highlightedEntityId, setHighlightedEntityId] = useState<string | null>(null);
  const [behaviorData, setBehaviorData] = useState<ParentChildBehaviorResponse | null>(
    initialBehaviorData ?? null,
  );
  const [behaviorLoading, setBehaviorLoading] = useState(false);
  const [behaviorError, setBehaviorError] = useState<string | null>(null);

  const studentId = hub?.child.studentId;
  useEffect(() => {
    setUnifiedChildFilter("all");
  }, [unifiedMode]);

  useEffect(() => {
    setExpandedSubjects({});
    setSelectedHomeworkSubject("all");
    setExpandedHomeworkGroups({ pending: true, returned: true, completed: false });
    setAckError(null);
    setAckErrorInfo(null);
    setHighlightedEntityId(null);
    setEncouragementOverrides({});
  }, [studentId]);

  const handleEncouragementSummaryChange = (
    targetType: EncouragementTargetType,
    targetId: string,
    next: ParentEncouragementSummary,
  ) => {
    setEncouragementOverrides((prev) => ({
      ...prev,
      [encouragementTargetKey(targetType, targetId)]: next,
    }));
  };

  useEffect(() => {
    if (!studentId) {
      setBehaviorData(null);
      setBehaviorError(null);
      setBehaviorLoading(false);
      return;
    }
    if (initialBehaviorData && initialBehaviorData.studentId === studentId) {
      setBehaviorData(initialBehaviorData);
      setBehaviorError(null);
      setBehaviorLoading(false);
      return;
    }
    let cancelled = false;
    setBehaviorData(null);
    setBehaviorError(null);
    setBehaviorLoading(true);
    fetchParentChildBehavior(studentId, 20)
      .then((res) => {
        if (!cancelled) {
          setBehaviorData(res);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBehaviorError(t.parent.behaviorLoadError);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBehaviorLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [studentId, initialBehaviorData, t.parent.behaviorLoadError]);

  useEffect(() => {
    if (!focusEntityId || !hub || loading) return;
    const matchedAsg = hub.assignments.find((a) => a.id === focusEntityId);
    if (matchedAsg) {
      setSelectedHomeworkSubject("all");
      const targetGroup =
        matchedAsg.submissionStatus === "pending"
          ? "pending"
          : matchedAsg.submissionStatus === "returned"
            ? "returned"
            : "completed";
      setExpandedHomeworkGroups((prev) => ({ ...prev, [targetGroup]: true }));
      setHighlightedEntityId(focusEntityId);
      window.setTimeout(() => {
        safeScrollIntoView(document.getElementById(`parent-assignment-${focusEntityId}`), {
          behavior: "smooth",
          block: "center",
        });
      }, 80);
      onConsumeFocusEntity?.();
      return;
    }
    const matchedTimeline = hub.timeline.find(
      (ev) =>
        ev.id === focusEntityId ||
        ev.announcementId === focusEntityId ||
        ev.behaviorLogId === focusEntityId ||
        ev.id === `tl_praise_${focusEntityId}`,
    );
    if (matchedTimeline) {
      setTimelineFilter("all");
      setHighlightedEntityId(matchedTimeline.id);
      window.setTimeout(() => {
        safeScrollIntoView(document.getElementById(`parent-timeline-${matchedTimeline.id}`), {
          behavior: "smooth",
          block: "center",
        });
      }, 80);
      window.setTimeout(() => {
        setHighlightedEntityId((curr) => (curr === matchedTimeline.id ? null : curr));
      }, 4500);
      onConsumeFocusEntity?.();
      return;
    }
    const matchedHighlight = hub.classroomHighlights?.items.find((item) => item.id === focusEntityId);
    if (matchedHighlight) {
      setHighlightedEntityId(matchedHighlight.id);
      window.setTimeout(() => {
        safeScrollIntoView(document.getElementById("parent-classroom-highlights"), {
          behavior: "smooth",
          block: "center",
        });
      }, 80);
      window.setTimeout(() => {
        setHighlightedEntityId((curr) => (curr === matchedHighlight.id ? null : curr));
      }, 4500);
      onConsumeFocusEntity?.();
      return;
    }
    const matchedClass = hub.enrolledClasses.some((c) => c.id === focusEntityId);
    if (matchedClass) {
      const targetId =
        (hub.classroomHighlights?.items.length ?? 0) > 0
          ? "parent-classroom-highlights"
          : "parent-behavior-section";
      setHighlightedEntityId(targetId);
      window.setTimeout(() => {
        safeScrollIntoView(document.getElementById(targetId), {
          behavior: "smooth",
          block: "center",
        });
      }, 80);
      window.setTimeout(() => {
        setHighlightedEntityId((curr) => (curr === targetId ? null : curr));
      }, 4500);
      onConsumeFocusEntity?.();
      return;
    }
    onConsumeFocusEntity?.();
  }, [focusEntityId, hub, loading, onConsumeFocusEntity]);

  const activeTimelineSource: ParentTimelineEvent[] = useMemo(() => {
    if (unifiedMode) {
      return (unifiedFeed?.timeline ?? []).filter((ev) => {
        if (unifiedChildFilter !== "all") {
          // 全校公告（无 studentId）始终保留，方便家长看到全校通知
          if (ev.studentId && ev.studentId !== unifiedChildFilter) {
            return false;
          }
        }
        return timelineFilter === "all" || ev.type === timelineFilter;
      });
    }
    return (hub?.timeline ?? []).filter(
      (ev) => timelineFilter === "all" || ev.type === timelineFilter,
    );
  }, [unifiedMode, unifiedFeed?.timeline, unifiedChildFilter, hub?.timeline, timelineFilter]);

  const filteredUnifiedTodos = useMemo(() => {
    if (!unifiedMode || !unifiedFeed) return [];
    if (unifiedChildFilter === "all") return unifiedFeed.todayTodoAssignments;
    return unifiedFeed.todayTodoAssignments.filter((item) => item.studentId === unifiedChildFilter);
  }, [unifiedMode, unifiedFeed, unifiedChildFilter]);

  const groupedTimeline = useMemo(() => {
    const now = new Date();
    const todayKey = getLocalDateKey(now);
    const weekAgoMs = now.getTime() - 7 * 24 * 60 * 60 * 1000;

    const today: ParentTimelineEvent[] = [];
    const thisWeek: ParentTimelineEvent[] = [];
    const earlier: ParentTimelineEvent[] = [];

    for (const ev of activeTimelineSource) {
      const parsed = new Date(ev.timestamp);
      if (Number.isNaN(parsed.getTime())) {
        earlier.push(ev);
        continue;
      }
      const evDateKey = getLocalDateKey(parsed);
      if (evDateKey === todayKey) {
        today.push(ev);
      } else if (parsed.getTime() >= weekAgoMs) {
        thisWeek.push(ev);
      } else {
        earlier.push(ev);
      }
    }

    return [
      { key: "today", label: t.parent.timelineGroupToday, items: today },
      { key: "thisWeek", label: t.parent.timelineGroupThisWeek, items: thisWeek },
      { key: "earlier", label: t.parent.timelineGroupEarlier, items: earlier },
    ].filter((g) => g.items.length > 0);
  }, [
    activeTimelineSource,
    t.parent.timelineGroupToday,
    t.parent.timelineGroupThisWeek,
    t.parent.timelineGroupEarlier,
  ]);

  const badgeClasses = (tone: ParentTimelineEvent["tone"]) => {
    if (tone === "emerald") return "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]";
    if (tone === "amber") return "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]";
    if (tone === "rose") return "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]";
    if (tone === "indigo") return "bg-[var(--parent-soft-pill)] text-[var(--parent-soft-pill-ink)]";
    return "bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]";
  };

  const dotClasses = (tone: ParentTimelineEvent["tone"]) => {
    if (tone === "emerald") return "bg-[var(--tone-success-ink)] ring-[var(--tone-success-bg)]";
    if (tone === "amber") return "bg-[var(--tone-warning-ink)] ring-[var(--tone-warning-bg)]";
    if (tone === "rose") return "bg-[var(--tone-danger-ink)] ring-[var(--tone-danger-bg)]";
    if (tone === "indigo") return "bg-[var(--role-primary)] ring-[var(--role-soft)]";
    return "bg-[var(--ink-muted)] ring-[var(--tone-neutral-bg)]";
  };

  const timelineIcon = (type: ParentTimelineEvent["type"], tone: ParentTimelineEvent["tone"]) => {
    if (type === "praise") {
      return <Sparkles className="h-3.5 w-3.5 text-[var(--role-primary)]" />;
    }
    if (type === "attendance") {
      return (
        <CalendarCheck
          className={`h-3.5 w-3.5 ${tone === "rose" ? "text-[var(--tone-danger-ink)]" : tone === "amber" ? "text-[var(--tone-warning-ink)]" : "text-[var(--tone-success-ink)]"}`}
        />
      );
    }
    if (type === "grade") {
      return (
        <Award
          className={`h-3.5 w-3.5 ${tone === "rose" ? "text-[var(--tone-danger-ink)]" : "text-[var(--role-primary)]"}`}
        />
      );
    }
    return <Megaphone className="h-3.5 w-3.5 text-[var(--tone-warning-ink)]" />;
  };

  const submissionStatusLabel = (
    status: "pending" | "submitted" | "graded" | "late" | "returned" | "excused",
  ) => {
    if (status === "graded") return t.common.submissionGraded;
    if (status === "submitted") return t.common.submissionSubmitted;
    if (status === "late") return t.common.submissionLate;
    if (status === "returned") return t.loop7.submissionReturned;
    if (status === "excused") return locale === "en" ? "Excused (EX)" : "免评 (EX)";
    return t.common.submissionPending;
  };

  function handleTimelineContactTeacher(event: ParentTimelineEvent) {
    if (!onContactTeacher) return;
    const childName = event.childName
      ? pick(event.childName, event.childNameEn || event.childName)
      : hub
        ? pick(hub.child.displayName, hub.child.displayNameEn)
        : locale === "en"
          ? "my child"
          : "孩子";
    const title = pick(event.titleZh, event.titleEn);
    const detail = pick(event.detailZh, event.detailEn);
    const subject =
      locale === "en" ? `Follow-up: ${title}` : `关于「${title}」的家校沟通`;
    const body =
      locale === "en"
        ? `Hello teacher, I noticed an update for ${childName}: ${title} (${detail}). Could you please share how we can best support at home?`
        : `老师您好，我关注到${childName}的动态「${title}」（${detail}），想了解一下孩子在学校的适应与状态，看看我们在家可以如何温和陪伴和配合支持。`;
    onContactTeacher({
      studentId: event.studentId,
      classId: event.classId,
      subject,
      body,
    });
  }

  function handleMistakeContactTeacher(subjectRaw: string, topics: string[]) {
    if (!onContactTeacher || !hub) return;
    const childName = pick(hub.child.displayName, hub.child.displayNameEn);
    const subjectName = localizeSubjectName(subjectRaw, locale);
    const topicText = topics.slice(0, 3).join(locale === "en" ? ", " : "、");
    const subject =
      locale === "en"
        ? `${subjectName} Review Support for ${childName}`
        : `关于${childName}${subjectName}薄弱知识点的辅导咨询`;
    const body =
      locale === "en"
        ? `Hello teacher, ${childName} currently has unmastered mistakes in ${subjectName}${topicText ? ` (${topicText})` : ""}. Could you advise on targeted practice we can do at home?`
        : `老师您好，${childName}在${subjectName}中有尚未掌握的错题${topicText ? `（涉及：${topicText}）` : ""}，想请教一下在家如何安排针对性巩固练习？`;
    onContactTeacher({
      subjectHint: subjectRaw,
      subjectHintEn: localizeSubjectName(subjectRaw, "en"),
      subject,
      body,
    });
  }

  async function handleQuickAcknowledge(announcementId: string) {
    setAckingId(announcementId);
    setAckError(null);
    setAckErrorInfo(null);
    try {
      const res = await acknowledgeAnnouncement(announcementId);
      onAnnouncementAcknowledged?.(announcementId, res.acknowledgedAt);
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t);
      setAckError(info.message);
      setAckErrorInfo(info);
    } finally {
      setAckingId(null);
    }
  }

  const nowMs = Date.now();

  const todaySummary = useMemo(
    () => (hub ? buildTodayCompanionSummary(hub) : null),
    [hub],
  );

  const groupedHomework = useMemo(
    () => groupAndFilterAssignments(hub?.assignments ?? [], selectedHomeworkSubject, nowMs),
    [hub?.assignments, selectedHomeworkSubject, nowMs],
  );

  const todayAttendanceMeta = useMemo(() => {
    if (!todaySummary?.todayAttendance) {
      return {
        label: t.parent.todayAttendanceNotRecorded,
        cls: "bg-[var(--parent-soft-pill)] text-[var(--ink-secondary)]",
      };
    }
    const st = todaySummary.todayAttendance.status;
    if (st === "present") {
      return {
        label: t.common.statusPresent,
        cls: "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]",
      };
    }
    if (st === "late") {
      return {
        label: t.common.statusLate,
        cls: "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
      };
    }
    if (st === "excused") {
      return {
        label: t.common.statusExcused,
        cls: "bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]",
      };
    }
    return {
      label: t.common.statusAbsent,
      cls: "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]",
    };
  }, [todaySummary, t.common, t.parent.todayAttendanceNotRecorded]);

  const overrideBadgeMeta = (overrideType: TimetableOverrideType) => {
    if (overrideType === "cancelled") {
      return {
        label: t.parent.timetableOverrideCancelled,
        cls: "bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]",
      };
    }
    if (overrideType === "substitute") {
      return {
        label: t.parent.timetableOverrideSubstitute,
        cls: "bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]",
      };
    }
    return {
      label: t.parent.timetableOverrideReschedule,
      cls: "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
    };
  };

  const renderLatePolicyHint = (asg: ParentChildAssignmentItem): string | null => {
    if (asg.latePolicy === "block") {
      return t.parent.assignmentLatePolicyBlock;
    }
    if (asg.latePolicy === "window" && asg.lateCutoffAt) {
      return t.parent.assignmentLatePolicyWindow.replace(
        "{time}",
        formatLocalDateTime(asg.lateCutoffAt, locale),
      );
    }
    if (asg.latePolicy === "deduct" && (asg.lateDeductPercent ?? 0) > 0) {
      return t.parent.assignmentLatePolicyDeduct.replace(
        "{percent}",
        String(asg.lateDeductPercent),
      );
    }
    return null;
  };

  const renderAssignmentCard = (asg: ParentChildAssignmentItem) => {
    const isOverduePending = isAssignmentOverdue(asg, nowMs);
    const isReturned = asg.submissionStatus === "returned";
    const isPendingRelease = isGradePendingReleaseForViewer(asg);
    const isHighlighted = highlightedEntityId === asg.id;
    const lateHint = renderLatePolicyHint(asg);
    return (
      <div
        key={asg.id}
        id={`parent-assignment-${asg.id}`}
        className={`rounded-xl border p-3 text-xs transition ${
          isHighlighted
            ? "border-[var(--role-primary)] bg-[var(--role-soft)] ring-2 ring-[var(--role-primary)]/30"
            : isOverduePending
              ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]"
              : isReturned
                ? "border-[var(--role-border)] bg-[var(--role-soft)]"
                : "border-[var(--surface-border)] bg-[var(--parent-card-sub)]"
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="text-sm font-semibold text-[var(--ink-primary)]">
                {pick(asg.titleZh, asg.titleEn)}
              </p>
              {asg.isTargeted && (
                <span className="rounded-full bg-[var(--tone-info-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-info-ink)]">
                  {t.parent.assignmentTargetedBadge}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[var(--ink-secondary)] tabular-nums">
              {pick(asg.courseNameZh, asg.courseNameEn)} · {t.common.dueDate}:{" "}
              {formatLocalDateTime(asg.dueAt, locale)}
            </p>
            {lateHint && (
              <p className="mt-1 inline-flex items-center rounded-md bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                {lateHint}
              </p>
            )}
          </div>
          {isPendingRelease ? (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--tone-warning-bg)] px-2.5 py-0.5 font-semibold text-[var(--tone-warning-ink)]"
              data-testid="parent-grade-pending-release-badge"
            >
              <Clock className="h-3 w-3" />
              成绩待发布
            </span>
          ) : typeof asg.score === "number" ? (
            <span className="shrink-0 rounded-full bg-[var(--tone-success-bg)] px-2.5 py-0.5 font-bold text-[var(--tone-success-ink)] tabular-nums">
              {asg.score}/{asg.maxScore}
            </span>
          ) : isOverduePending ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--tone-warning-bg)] px-2.5 py-0.5 font-semibold text-[var(--tone-warning-ink)]">
              <AlertCircle className="h-3 w-3" />
              {t.parent.overdueWarningBadge}
            </span>
          ) : isReturned ? (
            <span className="shrink-0 rounded-full bg-[var(--tone-warning-bg)] px-2.5 py-0.5 font-semibold text-[var(--tone-warning-ink)]">
              {submissionStatusLabel("returned")}
            </span>
          ) : (
            <span className="shrink-0 rounded-full bg-[var(--parent-soft-pill)] px-2.5 py-0.5 font-medium text-[var(--ink-secondary)]">
              {submissionStatusLabel(asg.submissionStatus)}
            </span>
          )}
        </div>

        {isPendingRelease && (
          <div className="mt-2 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-1.5 text-[11px] text-[var(--tone-warning-ink)]">
            老师已完成批改，成绩与评语将在全班统一放分后为您展示。
          </div>
        )}

        {!isPendingRelease && asg.feedback && (
          <div className="mt-2 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-2.5 text-[var(--ink-primary)]">
            <span className="font-semibold text-[var(--ink-primary)]">
              {t.parent.gradesTeacherFeedback}:{" "}
            </span>
            {asg.feedback}
          </div>
        )}

        {!isPendingRelease && asg.aiFeedback?.feedback && (
          <div className="mt-2 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] p-2.5 text-[var(--role-soft-ink)]">
            <span className="inline-flex items-center gap-1 font-semibold text-[var(--role-soft-ink)]">
              <Sparkles className="h-3 w-3 text-[var(--role-primary)]" />
              {t.parent.gradesAiFeedback}:
            </span>{" "}
            {asg.aiFeedback.feedback}
          </div>
        )}

        {onAskAiForAssignment && (
          <div className="mt-2.5 flex justify-end">
            <button
              type="button"
              data-testid={`ask-ai-assignment-${asg.id}`}
              onClick={() => onAskAiForAssignment(asg)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)] focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:outline-none"
            >
              <Sparkles className="h-3 w-3 text-[var(--role-primary)]" />
              <span>{t.parent.homeworkAskAiBtn}</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  const inlineAiBar = (
    <InlineContextualAgentBar
      role="parent"
      slotId="parent-timeline-ai"
      testId="parent-timeline-inline-ai"
      title={
        locale === "en"
          ? "AI Family Companion Brief"
          : "AI 伴学动态解读与温和建议"
      }
      subtitle={
        hub
          ? locale === "en"
            ? "Interpret today's attendance, homework & school notices right inside your timeline — confirm any to-dos before creating them."
            : "在成长动态流原地解读考勤、作业与校园通知，生成低焦虑家庭沟通建议，并支持确认后创建待办。"
          : locale === "en"
            ? "Get calm, low-anxiety home companion tips anytime — bind your child's account to personalize insights with live school updates."
            : "随时获取低焦虑家庭伴学与温和沟通建议；绑定孩子账号后即可结合每日校园动态精准解读。"
      }
      placeholder={
        locale === "en"
          ? "Ask how to follow up on today's updates gently..."
          : "输入想了解的动态或沟通场景，例如：怎么温和提醒今晚待办作业…"
      }
      quickPrompts={
        hub
          ? [
              locale === "en"
                ? "Summarize today's key updates and give 2 gentle encouragement openers"
                : "帮我解读孩子近期动态，并给 2 句温和不施压的晚间鼓励开场白",
              locale === "en"
                ? "Turn pending homework and weak topics into a 15-minute home companion checklist"
                : "把待完成作业和薄弱错题整理成今晚 15 分钟家庭伴学清单",
              locale === "en"
                ? "Draft a polite note to the teacher about recent progress"
                : "基于近期学情帮我起草一条发给任课老师的礼貌沟通留言",
            ]
          : [
              locale === "en"
                ? "Give 2 gentle, low-anxiety evening conversation openers after school"
                : "给我 2 句放学后温和不施压的亲子沟通开场白",
              locale === "en"
                ? "How can we build a calm 15-minute evening homework check-in routine?"
                : "如何建立轻松高效的每晚 15 分钟家庭伴学与作业复盘节奏？",
              locale === "en"
                ? "Draft a polite introductory message to stay in touch with the class teacher"
                : "帮我起草一条发给班主任的礼貌家校沟通问候留言",
            ]
      }
      transientEntity={
        hub
          ? {
              type: "student",
              id: hub.child.studentId,
              label: pick(hub.child.displayName, hub.child.displayNameEn),
              sublabel:
                locale === "en"
                  ? `${todaySummary?.dueTodayCount ?? 0} due today`
                  : `今日待办 ${todaySummary?.dueTodayCount ?? 0} 项`,
            }
          : undefined
      }
    />
  );

  if (unifiedMode) {
    return (
      <div className="space-y-4 sm:space-y-5" data-testid="parent-unified-feed-panel">
        {unifiedError && unifiedFeed && (
          <InlineErrorAlert
            message={unifiedError}
            retryLabel={t.common.retry}
            onRetry={onRetryUnified}
          />
        )}

        {unifiedLoading && !unifiedFeed ? (
          <div className="parent-editorial-card rounded-2xl p-5">
            <TimelineSkeleton count={4} />
          </div>
        ) : unifiedError && !unifiedFeed ? (
          <InlineErrorAlert
            message={unifiedError}
            retryLabel={t.common.retry}
            onRetry={onRetryUnified}
          />
        ) : unifiedFeed ? (
          <ContentFadeIn className="space-y-4 sm:space-y-5">
            {/* 跨子女快捷筛选与各子女考勤概览条 */}
            <section
              data-testid="parent-unified-summary-strip"
              className="parent-editorial-card rounded-2xl p-3.5 sm:p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div
                  data-testid="parent-unified-child-filter"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <button
                    type="button"
                    data-testid="parent-unified-filter-all"
                    aria-pressed={unifiedChildFilter === "all"}
                    onClick={() => setUnifiedChildFilter("all")}
                    className={`rounded-full px-3 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                      unifiedChildFilter === "all"
                        ? "bg-[var(--parent-accent-bg)] text-[var(--parent-accent-ink)] shadow-2xs"
                        : "bg-[var(--parent-soft-pill)] text-[var(--parent-soft-pill-ink)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    {t.parent.allChildrenTab} ({unifiedFeed.children.length})
                  </button>
                  {unifiedFeed.children.map((child) => {
                    const active = unifiedChildFilter === child.studentId;
                    return (
                      <button
                        key={child.studentId}
                        type="button"
                        data-testid={`parent-unified-filter-${child.studentId}`}
                        aria-pressed={active}
                        onClick={() => setUnifiedChildFilter(child.studentId)}
                        className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                          active
                            ? "bg-[var(--parent-accent-bg)] text-[var(--parent-accent-ink)] shadow-2xs"
                            : "bg-[var(--parent-soft-pill)] text-[var(--parent-soft-pill-ink)] hover:bg-[var(--surface-hover)]"
                        }`}
                      >
                        <span>{pick(child.displayName, child.displayNameEn)}</span>
                        <span className="text-[10px] opacity-80">
                          · {pick(child.className, child.classNameEn)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {unifiedFeed.attendanceSummaries.length > 0 && (
                <div className="mt-3 grid gap-2 border-t border-[var(--surface-border)] pt-3 sm:grid-cols-2 lg:grid-cols-3">
                  {unifiedFeed.attendanceSummaries.map((att) => (
                    <button
                      key={att.studentId}
                      type="button"
                      onClick={() => onSelectChildFromFeed?.(att.studentId)}
                      className="flex items-center justify-between gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-3 py-2 text-left text-xs transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-[var(--ink-primary)]">
                          {pick(att.childName, att.childNameEn)}
                        </p>
                        <p className="truncate text-[11px] text-[var(--ink-muted)]">
                          {pick(att.className, att.classNameEn)}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            att.absent > 0
                              ? "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                              : att.late > 0
                                ? "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                                : "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                          }`}
                        >
                          {t.parent.statAttendanceRate} {att.rate}%
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <div className="grid gap-6 xl:grid-cols-12">
              {/* 左侧 (7/12)：跨子女聚合时间线 */}
              <section
                data-testid="parent-unified-timeline"
                className="parent-editorial-card min-w-0 rounded-2xl p-5 sm:p-6 xl:col-span-7"
              >
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Clock className="h-4 w-4 text-[var(--role-primary)]" />
                    <h2 className="text-base font-bold text-[var(--ink-primary)]">
                      {t.parent.timelineTitle}
                    </h2>
                  </div>

                  <div className="flex flex-wrap gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] p-1">
                    {(
                      [
                        { id: "all", label: t.parent.timelineFilterAll },
                        { id: "praise", label: t.parent.timelineFilterPraise },
                        { id: "attendance", label: t.parent.timelineFilterAttendance },
                        { id: "grade", label: t.parent.timelineFilterGrades },
                        { id: "announcement", label: t.parent.timelineFilterAnnouncements },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setTimelineFilter(item.id)}
                        className={`rounded-lg px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                          timelineFilter === item.id
                            ? "bg-[var(--parent-accent-bg)] text-[var(--parent-accent-ink)] shadow-2xs"
                            : "text-[var(--ink-secondary)] hover:bg-[var(--surface-card)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                {ackError && (
                  <div className="mb-3">
                    <InlineErrorAlert
                      message={ackError}
                      errorCode={ackErrorInfo?.code}
                      requestId={ackErrorInfo?.requestId}
                      dismissLabel={t.common.dismiss}
                      onDismiss={() => {
                        setAckError(null);
                        setAckErrorInfo(null);
                      }}
                    />
                  </div>
                )}

                {groupedTimeline.length === 0 ? (
                  <EmptyState illustration="schedule" title={t.parent.timelineEmpty} />
                ) : (
                  <div className="space-y-5">
                    {groupedTimeline.map((group) => (
                      <div key={group.key}>
                        <div className="mb-2.5 flex items-center gap-2">
                          <span className="rounded-full bg-[var(--parent-soft-pill)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--parent-soft-pill-ink)]">
                            {group.label}
                          </span>
                          <div className="h-px flex-1 bg-[var(--surface-border)]" />
                        </div>
                        <div className="relative space-y-3 pl-6 before:absolute before:top-2 before:bottom-2 before:left-[9px] before:w-[2px] before:bg-[var(--role-border)]">
                          {group.items.map((event) => {
                            const isAbnormal = Boolean(event.actionHint);
                            const isLowScore =
                              event.actionHint === "low_score" ||
                              (event.type === "grade" && event.tone === "rose");
                            const isHighRisk = event.tone === "rose";
                            const evChildName = event.childName
                              ? pick(event.childName, event.childNameEn || event.childName)
                              : null;
                            const evClassName = event.className
                              ? pick(event.className, event.classNameEn || event.className)
                              : null;

                            return (
                              <article
                                key={event.id}
                                id={`parent-timeline-${event.id}`}
                                data-testid={`parent-unified-timeline-item-${event.id}`}
                                className={`relative rounded-xl border p-3.5 transition ${
                                  isHighRisk
                                    ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)]"
                                    : event.tone === "amber"
                                      ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]"
                                      : "border-[var(--surface-border)] bg-[var(--parent-card-sub)]"
                                }`}
                              >
                                <span
                                  className={`absolute top-4 -left-[21px] h-3 w-3 rounded-full ring-4 ${dotClasses(
                                    event.tone,
                                  )}`}
                                />
                                {/* 子女姓名与班级归属徽章（或全校公告标识） */}
                                <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                                  {evChildName ? (
                                    <button
                                      type="button"
                                      data-testid="parent-feed-child-badge"
                                      onClick={() => {
                                        if (event.studentId) {
                                          onSelectChildFromFeed?.(event.studentId);
                                        }
                                      }}
                                      className="inline-flex items-center gap-1 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                                    >
                                      <span>{evChildName}</span>
                                      {evClassName && (
                                        <span className="opacity-80">· {evClassName}</span>
                                      )}
                                    </button>
                                  ) : event.type === "announcement" ? (
                                    <span
                                      data-testid="parent-feed-schoolwide-badge"
                                      className="inline-flex items-center rounded-full bg-[var(--parent-soft-pill)] px-2 py-0.5 text-[10px] font-semibold text-[var(--parent-soft-pill-ink)]"
                                    >
                                      {evClassName || t.parent.unifiedSchoolWideBadge}
                                    </span>
                                  ) : null}
                                  {isLowScore && (
                                    <span
                                      data-testid="parent-low-score-badge"
                                      className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-danger-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-danger-ink)]"
                                    >
                                      <AlertCircle className="h-3 w-3" />
                                      <span>{t.parent.lowScoreAlertBadge}</span>
                                    </span>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    {timelineIcon(event.type, event.tone)}
                                    <h3 className="truncate text-sm font-semibold text-[var(--ink-primary)]">
                                      {pick(event.titleZh, event.titleEn)}
                                    </h3>
                                  </div>
                                  <span
                                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badgeClasses(
                                      event.tone,
                                    )}`}
                                  >
                                    {pick(event.badgeZh, event.badgeEn)}
                                  </span>
                                </div>
                                <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                                  {pick(event.detailZh, event.detailEn)}
                                </p>
                                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                                  <p className="text-[11px] text-[var(--ink-secondary)] tabular-nums">
                                    {formatLocalDate(event.timestamp, locale)}
                                  </p>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {event.type === "announcement" && event.announcementId && (
                                      event.acknowledgedByMe ? (
                                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--tone-success-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-success-ink)]">
                                          <CheckCircle2 className="h-3 w-3" />
                                          <span>{t.parent.receiptConfirmedBadge}</span>
                                        </span>
                                      ) : (
                                        <button
                                          type="button"
                                          disabled={ackingId === event.announcementId}
                                          onClick={() =>
                                            void handleQuickAcknowledge(event.announcementId!)
                                          }
                                          className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-primary-ink)] transition hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                                        >
                                          <CheckCircle2 className="h-3 w-3" />
                                          <span>
                                            {ackingId === event.announcementId
                                              ? t.parent.confirmingReceiptBtn
                                              : t.parent.confirmReceiptBtn}
                                          </span>
                                        </button>
                                      )
                                    )}
                                    {isAbnormal && onContactTeacher && (
                                      <button
                                        type="button"
                                        onClick={() => handleTimelineContactTeacher(event)}
                                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                                      >
                                        <MessageSquareHeart className="h-3 w-3 text-[var(--role-primary)]" />
                                        <span>{t.parent.contactTeacherBtn}</span>
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 右侧 (5/12)：跨子女今日待办作业清单 */}
              <div className="min-w-0 space-y-5 xl:col-span-5">
                <section
                  id="parent-assignments-section"
                  data-testid="parent-unified-todo-list"
                  className="parent-editorial-card rounded-2xl p-5"
                >
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ClipboardCheck className="h-5 w-5 text-[var(--role-primary)]" />
                      <h2 className="text-base font-bold text-[var(--ink-primary)]">
                        {t.parent.unifiedTodoTitle}
                      </h2>
                    </div>
                    <span className="rounded-full bg-[var(--parent-soft-pill)] px-2.5 py-0.5 text-xs font-bold text-[var(--parent-soft-pill-ink)] tabular-nums">
                      {filteredUnifiedTodos.length}
                    </span>
                  </div>

                  {filteredUnifiedTodos.length === 0 ? (
                    <EmptyState
                      illustration="assignments"
                      title={t.parent.unifiedTodoEmpty}
                      compact
                    />
                  ) : (
                    <div className="space-y-2.5">
                      {filteredUnifiedTodos.map((todo) => (
                        <div
                          key={`${todo.studentId}-${todo.id}`}
                          className={`rounded-xl border p-3 text-xs transition ${
                            todo.isOverdue
                              ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]"
                              : todo.submissionStatus === "returned"
                                ? "border-[var(--role-border)] bg-[var(--role-soft)]"
                                : "border-[var(--surface-border)] bg-[var(--parent-card-sub)]"
                          }`}
                        >
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
                            <button
                              type="button"
                              onClick={() => onSelectChildFromFeed?.(todo.studentId)}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--role-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[10px] font-semibold text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                            >
                              <span>{pick(todo.childName, todo.childNameEn)}</span>
                              <span className="opacity-80">
                                · {pick(todo.className, todo.classNameEn)}
                              </span>
                            </button>
                            {todo.isOverdue ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--tone-warning-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-warning-ink)]">
                                <AlertCircle className="h-3 w-3" />
                                {t.parent.overdueWarningBadge}
                              </span>
                            ) : todo.submissionStatus === "returned" ? (
                              <span className="rounded-full bg-[var(--tone-info-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-info-ink)]">
                                {submissionStatusLabel("returned")}
                              </span>
                            ) : (
                              <span className="rounded-full bg-[var(--parent-soft-pill)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)]">
                                {submissionStatusLabel("pending")}
                              </span>
                            )}
                          </div>
                          <p className="text-sm font-semibold text-[var(--ink-primary)]">
                            {pick(todo.titleZh, todo.titleEn)}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-secondary)] tabular-nums">
                            <span>
                              {pick(todo.courseNameZh, todo.courseNameEn)} · {t.common.dueDate}:{" "}
                              {formatLocalDateTime(todo.dueAt, locale)}
                            </span>
                            {onSelectChildFromFeed && (
                              <button
                                type="button"
                                onClick={() => onSelectChildFromFeed(todo.studentId)}
                                className="inline-flex items-center gap-0.5 font-semibold text-[var(--role-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                              >
                                <span>{t.parent.viewChildDetailBtn}</span>
                                <ArrowRight className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </div>
          </ContentFadeIn>
        ) : !hasLinkedChild ? (
          <ParentUnlinkedGuard onChildLinked={onChildLinked} />
        ) : null}
      </div>
    );
  }

  return (
    <div className={`space-y-4 sm:space-y-5 transition-opacity ${isTransitioning ? "opacity-70" : ""}`}>
      {hubError && hub && (
        <InlineErrorAlert
          message={hubError}
          errorCode={hubErrorCode}
          requestId={hubErrorRequestId}
          retryLabel={t.common.retry}
          onRetry={onRetry}
        />
      )}

      {loading && !hub ? (
        <div className="parent-editorial-card rounded-2xl p-5">
          <TimelineSkeleton count={4} />
        </div>
      ) : hubError && !hub ? (
        <InlineErrorAlert
          message={hubError}
          errorCode={hubErrorCode}
          requestId={hubErrorRequestId}
          retryLabel={t.common.retry}
          onRetry={onRetry}
        />
      ) : hub ? (
        <ContentFadeIn className="space-y-4 sm:space-y-5">
          {/* Today's Companion Snapshot Strip */}
          {todaySummary && (
            <section
              data-testid="parent-today-companion-strip"
              className="parent-editorial-card rounded-2xl p-3.5 sm:p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-[var(--role-primary)]" />
                  <h2 className="text-sm font-bold text-[var(--ink-primary)]">
                    {t.parent.todayCompanionTitle}
                  </h2>
                  <span
                    data-testid="parent-today-attendance-badge"
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${todayAttendanceMeta.cls}`}
                  >
                    {t.parent.todayAttendanceLabel}: {todayAttendanceMeta.label}
                  </span>
                  {todaySummary.todayAttendanceAnomalies.length > 0 && (
                    <span
                      data-testid="parent-today-attendance-anomalies"
                      className="rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--tone-warning-ink)]"
                    >
                      {t.parent.todayAttendanceAnomalyPeriods.replace(
                        "{periods}",
                        todaySummary.todayAttendanceAnomalies
                          .map((rec) => rec.periodLabel?.trim() || t.parent.attendanceFullDayLabel)
                          .join(locale === "en" ? ", " : "、"),
                      )}
                    </span>
                  )}
                </div>
                {onQuickLeave && (
                  <button
                    type="button"
                    data-testid="parent-quick-leave-button"
                    onClick={onQuickLeave}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--role-primary-ink)] shadow-2xs transition hover:bg-[var(--role-primary-hover)] focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:outline-none"
                  >
                    <FilePlus2 className="h-3.5 w-3.5" />
                    <span>{t.parent.quickLeaveBtn}</span>
                  </button>
                )}
              </div>

              <div className="mt-2.5 grid gap-3 border-t border-[var(--surface-border)] pt-2.5 md:grid-cols-2 md:divide-x md:divide-[var(--surface-border)]">
                {/* Today's Timetable Preview */}
                <div className="min-w-0">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-[var(--ink-secondary)]">
                      {t.parent.todayTimetableLabel}
                    </span>
                    {todaySummary.schoolEndTime && (
                      <span className="rounded-full border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-2 py-0.5 font-medium text-[var(--ink-secondary)] tabular-nums">
                        {t.parent.todaySchoolEndLabel} {todaySummary.schoolEndTime}
                      </span>
                    )}
                  </div>
                  {todaySummary.todaySlots.length === 0 ? (
                    <p className="mt-1 text-xs text-[var(--ink-muted)]">
                      {t.parent.todayTimetableEmpty}
                    </p>
                  ) : (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {todaySummary.todaySlots.slice(0, 4).map((slot) => {
                        const ovBadge = slot.overrideType
                          ? overrideBadgeMeta(slot.overrideType)
                          : null;
                        return (
                          <span
                            key={slot.id}
                            data-override-type={slot.overrideType ?? undefined}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium tabular-nums ${
                              slot.isCancelled
                                ? "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-muted)] opacity-75"
                                : slot.overrideType
                                  ? "border-[var(--tone-warning-border)] bg-[var(--parent-card-sub)] text-[var(--ink-primary)]"
                                  : "border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-[var(--ink-primary)]"
                            }`}
                          >
                            <span className={slot.isCancelled ? "line-through" : undefined}>
                              {slot.subject}
                            </span>
                            <span className="text-[10px] text-[var(--ink-muted)]">
                              {slot.startTime}
                            </span>
                            {ovBadge && (
                              <span
                                className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${ovBadge.cls}`}
                              >
                                {ovBadge.label}
                              </span>
                            )}
                          </span>
                        );
                      })}
                      {todaySummary.todaySlots.length > 4 && (
                        <span className="inline-flex items-center rounded-lg bg-[var(--parent-soft-pill)] px-2 py-1 text-[11px] font-semibold text-[var(--parent-soft-pill-ink)]">
                          +{todaySummary.todaySlots.length - 4}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Today's Homework & Action Counters */}
                <div className="flex flex-wrap items-center gap-2 text-xs md:pl-3">
                  {todaySummary.dueTodayCount === 0 &&
                  todaySummary.overdueCount === 0 &&
                  todaySummary.returnedCount === 0 ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-[var(--tone-success-ink)]">
                      <CheckCircle2 className="h-4 w-4" />
                      <span>{t.parent.todayHomeworkAllClear}</span>
                    </span>
                  ) : (
                    <>
                      <span className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 font-semibold text-[var(--ink-primary)] tabular-nums">
                        <span>{t.parent.todayHomeworkDueLabel}</span>
                        <strong className="text-[var(--role-accent-fg)]">
                          {todaySummary.dueTodayCount}
                        </strong>
                      </span>
                      {todaySummary.overdueCount > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--tone-warning-bg)] px-2.5 py-1 font-semibold text-[var(--tone-warning-ink)] tabular-nums">
                          <span>{t.parent.todayHomeworkOverdueLabel}</span>
                          <strong>{todaySummary.overdueCount}</strong>
                        </span>
                      )}
                      {todaySummary.returnedCount > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--tone-info-bg)] px-2.5 py-1 font-semibold text-[var(--tone-info-ink)] tabular-nums">
                          <span>{t.parent.todayHomeworkReturnedLabel}</span>
                          <strong>{todaySummary.returnedCount}</strong>
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* Today's Classroom Highlights & Parent Encouragement Card */}
          <ClassroomHighlightsCard
            studentId={hub.child.studentId}
            childDisplayName={pick(hub.child.displayName, hub.child.displayNameEn)}
            highlights={hub.classroomHighlights}
            encouragementOverrides={encouragementOverrides}
            highlightedLogId={highlightedEntityId}
            onSummaryChange={handleEncouragementSummaryChange}
            onFilterTimelinePraise={() => {
              setTimelineFilter("praise");
              safeScrollIntoView(document.getElementById("parent-timeline-section"), {
                behavior: "smooth",
                block: "start",
              });
            }}
          />

          {inlineAiBar}

          <div className="grid gap-6 xl:grid-cols-12">
          {/* Left Column (7/12): Grouped Growth Timeline with Vertical Rail */}
          <section
            id="parent-timeline-section"
            className="parent-editorial-card min-w-0 rounded-2xl p-5 sm:p-6 xl:col-span-7"
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-[var(--role-primary)]" />
                <h2 className="text-base font-bold text-[var(--ink-primary)]">{t.parent.timelineTitle}</h2>
              </div>

              <div className="flex flex-wrap gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] p-1">
                {(
                  [
                    { id: "all", label: t.parent.timelineFilterAll },
                    { id: "praise", label: t.parent.timelineFilterPraise },
                    { id: "attendance", label: t.parent.timelineFilterAttendance },
                    { id: "grade", label: t.parent.timelineFilterGrades },
                    { id: "announcement", label: t.parent.timelineFilterAnnouncements },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTimelineFilter(item.id)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                      timelineFilter === item.id
                        ? "bg-[var(--parent-accent-bg)] text-[var(--parent-accent-ink)] shadow-2xs"
                        : "text-[var(--ink-secondary)] hover:bg-[var(--surface-card)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {ackError && (
              <div className="mb-3">
                <InlineErrorAlert
                  message={ackError}
                  errorCode={ackErrorInfo?.code}
                  requestId={ackErrorInfo?.requestId}
                  dismissLabel={t.common.dismiss}
                  onDismiss={() => {
                    setAckError(null);
                    setAckErrorInfo(null);
                  }}
                />
              </div>
            )}

            {groupedTimeline.length === 0 ? (
              <EmptyState illustration="schedule" title={t.parent.timelineEmpty} />
            ) : (
              <div className="space-y-5">
                {groupedTimeline.map((group) => (
                  <div key={group.key}>
                    <div className="mb-2.5 flex items-center gap-2">
                      <span className="rounded-full bg-[var(--parent-soft-pill)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--parent-soft-pill-ink)]">
                        {group.label}
                      </span>
                      <div className="h-px flex-1 bg-[var(--surface-border)]" />
                    </div>
                    <div className="relative space-y-3 pl-6 before:absolute before:top-2 before:bottom-2 before:left-[9px] before:w-[2px] before:bg-[var(--role-border)]">
                      {group.items.map((event) => {
                        const isAbnormal = Boolean(event.actionHint);
                        const isPraise = event.type === "praise";
                        const isLowScore =
                          event.actionHint === "low_score" ||
                          (event.type === "grade" && event.tone === "rose");
                        const isHighRisk = event.tone === "rose";
                        const canEncourage =
                          Boolean(event.targetType && event.targetId) &&
                          (isPraise || (event.type === "grade" && event.tone === "emerald"));
                        const resolvedEncSummary =
                          event.targetType && event.targetId
                            ? (encouragementOverrides[
                                encouragementTargetKey(event.targetType, event.targetId)
                              ] ?? event.encouragement)
                            : undefined;
                        return (
                          <article
                            key={event.id}
                            id={`parent-timeline-${event.id}`}
                            data-testid={`parent-timeline-item-${event.id}`}
                            className={`relative rounded-xl border p-3.5 transition ${
                              highlightedEntityId === event.id
                                ? "border-[var(--role-primary)] bg-[var(--role-soft)] ring-2 ring-[var(--role-primary)]/40"
                                : isPraise
                                  ? "border-[var(--role-border)] bg-[var(--role-soft)]"
                                  : isHighRisk
                                    ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)]"
                                    : event.tone === "amber"
                                      ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]"
                                      : "border-[var(--surface-border)] bg-[var(--parent-card-sub)]"
                            }`}
                          >
                            {/* Timeline Rail Dot */}
                            <span
                              className={`absolute top-4 -left-[21px] h-3 w-3 rounded-full ring-4 ${dotClasses(
                                event.tone,
                              )}`}
                            />
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
                                {timelineIcon(event.type, event.tone)}
                                <h3 className="truncate text-sm font-semibold text-[var(--ink-primary)]">
                                  {pick(event.titleZh, event.titleEn)}
                                </h3>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                {isLowScore && (
                                  <span
                                    data-testid="parent-low-score-badge"
                                    className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-danger-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-danger-ink)]"
                                  >
                                    <AlertCircle className="h-3 w-3" />
                                    <span>{t.parent.lowScoreAlertBadge}</span>
                                  </span>
                                )}
                                <span
                                  className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badgeClasses(
                                    event.tone,
                                  )}`}
                                >
                                  {pick(event.badgeZh, event.badgeEn)}
                                </span>
                              </div>
                            </div>
                            <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                              {pick(event.detailZh, event.detailEn)}
                            </p>
                            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                              <p className="text-[11px] text-[var(--ink-secondary)] tabular-nums">
                                {formatLocalDate(event.timestamp, locale)}
                              </p>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {event.type === "announcement" && event.announcementId && (
                                  event.acknowledgedByMe ? (
                                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--tone-success-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--tone-success-ink)]">
                                      <CheckCircle2 className="h-3 w-3" />
                                      <span>{t.parent.receiptConfirmedBadge}</span>
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={ackingId === event.announcementId}
                                      onClick={() =>
                                        void handleQuickAcknowledge(event.announcementId!)
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-primary-ink)] transition hover:opacity-90 disabled:opacity-50"
                                    >
                                      <CheckCircle2 className="h-3 w-3" />
                                      <span>
                                        {ackingId === event.announcementId
                                          ? t.parent.confirmingReceiptBtn
                                          : t.parent.confirmReceiptBtn}
                                      </span>
                                    </button>
                                  )
                                )}
                                {isAbnormal && onContactTeacher && (
                                  <button
                                    type="button"
                                    onClick={() => handleTimelineContactTeacher(event)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)]"
                                  >
                                    <MessageSquareHeart className="h-3 w-3 text-[var(--role-primary)]" />
                                    <span>{t.parent.contactTeacherBtn}</span>
                                  </button>
                                )}
                              </div>
                            </div>
                            {canEncourage && event.targetType && event.targetId && (
                              <div className="mt-2.5 border-t border-[var(--surface-border)] pt-2.5">
                                <ParentEncouragementBar
                                  studentId={hub.child.studentId}
                                  targetType={event.targetType}
                                  targetId={event.targetId}
                                  summary={resolvedEncSummary}
                                  compact
                                  onSummaryChange={handleEncouragementSummaryChange}
                                />
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Right Column (5/12): Weekly Report Promo + Mistake Mastery Drill-Down + Homework & Grades */}
          <div className="min-w-0 space-y-5 xl:col-span-5">
            {/* Editorial Weekly AI Report Promo Card */}
            {onOpenWeeklyReports && (
              <section className="parent-report-card rounded-2xl p-5 shadow-2xs">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--parent-accent-bg)] px-2.5 py-0.5 text-[10px] font-bold tracking-wide text-[var(--parent-accent-ink)]">
                      <Sparkles className="h-3 w-3 text-[var(--parent-accent-ink)]" />
                      {t.parent.weeklyPromoTag}
                    </span>
                    <h2 className="mt-2 text-base font-bold text-[var(--ink-primary)]">
                      {t.parent.weeklyPromoTitle}
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                      {t.parent.weeklyPromoDesc}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onOpenWeeklyReports}
                  className="mt-3.5 inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-2 text-xs font-semibold text-[var(--role-primary-ink)] shadow-2xs transition hover:bg-[var(--role-primary-hover)]"
                >
                  <span>{t.parent.weeklyPromoCta}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </section>
            )}

            {/* Mistake Mastery Card with Subject Localization & Progressive Disclosure */}
            <section id="parent-mistakes-section" className="parent-editorial-card rounded-2xl p-5">
              <button
                type="button"
                data-testid="parent-mistakes-toggle"
                onClick={() => setMistakesDetailsExpanded((prev) => !prev)}
                aria-expanded={mistakesDetailsExpanded}
                className="flex w-full items-center justify-between gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <div className="flex items-center gap-2">
                  <BookOpen className="h-5 w-5 text-[var(--role-primary)]" />
                  <div>
                    <h2 className="text-base font-bold text-[var(--ink-primary)]">
                      {t.parent.mistakesSummaryTitle}
                    </h2>
                    {hub.mistakesSummary.total > 0 && (
                      <p className="text-[11px] text-[var(--ink-secondary)] tabular-nums">
                        {t.parent.mistakesMasteredLabel} {hub.mistakesSummary.mastered} ·{" "}
                        {t.parent.mistakesReviewingLabel} {hub.mistakesSummary.reviewing} ·{" "}
                        {t.parent.mistakesUnmasteredLabel} {hub.mistakesSummary.unmastered}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="rounded-full bg-[var(--parent-soft-pill)] px-2.5 py-0.5 text-xs font-bold text-[var(--parent-soft-pill-ink)] tabular-nums">
                    {hub.mistakesSummary.masteryRate}%
                  </span>
                  {mistakesDetailsExpanded ? (
                    <ChevronUp className="h-4 w-4 text-[var(--ink-muted)]" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-[var(--ink-muted)]" />
                  )}
                </div>
              </button>

              {mistakesDetailsExpanded && (
                <div className="mt-3 border-t border-[var(--surface-border)] pt-3">
                  {hub.mistakesSummary.total === 0 ? (
                    <EmptyState illustration="mistakes" title={t.parent.mistakesEmpty} compact />
                  ) : (
                    <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] p-2.5">
                      <p className="text-[11px] text-[var(--tone-success-ink)]">
                        {t.parent.mistakesMasteredLabel}
                      </p>
                      <p className="mt-0.5 text-lg font-bold text-[var(--tone-success-ink)] tabular-nums">
                        {hub.mistakesSummary.mastered}
                      </p>
                    </div>
                    <div className="rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-2.5">
                      <p className="text-[11px] text-[var(--tone-warning-ink)]">
                        {t.parent.mistakesReviewingLabel}
                      </p>
                      <p className="mt-0.5 text-lg font-bold text-[var(--tone-warning-ink)] tabular-nums">
                        {hub.mistakesSummary.reviewing}
                      </p>
                    </div>
                    <div className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] p-2.5">
                      <p className="text-[11px] text-[var(--tone-danger-ink)]">
                        {t.parent.mistakesUnmasteredLabel}
                      </p>
                      <p className="mt-0.5 text-lg font-bold text-[var(--tone-danger-ink)] tabular-nums">
                        {hub.mistakesSummary.unmastered}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {hub.mistakesSummary.bySubject.map((sub) => {
                      const pct = sub.total > 0 ? Math.round((sub.mastered / sub.total) * 100) : 0;
                      const isExpanded = Boolean(expandedSubjects[sub.subject]);
                      const localizedSubject = localizeSubjectName(sub.subject, locale);
                      const weakItems = sub.weakItems ?? [];
                      return (
                        <div
                          key={sub.subject}
                          className="rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-xs transition"
                        >
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            onClick={() =>
                              setExpandedSubjects((prev) => ({
                                ...prev,
                                [sub.subject]: !prev[sub.subject],
                              }))
                            }
                            className="w-full p-2.5 text-left"
                          >
                            <div className="flex items-center justify-between font-semibold text-[var(--ink-primary)]">
                              <span className="inline-flex items-center gap-1.5">
                                <span>{localizedSubject}</span>
                                {isExpanded ? (
                                  <ChevronUp className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                                )}
                              </span>
                              <span className="tabular-nums">
                                {sub.mastered}/{sub.total} ({pct}%)
                              </span>
                            </div>
                            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--surface-border)]">
                              <div
                                className="h-full rounded-full bg-[var(--tone-success-ink)] transition-[width]"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </button>

                          {isExpanded && (
                            <div className="space-y-2 border-t border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2.5">
                              {weakItems.length === 0 ? (
                                <p className="text-[11px] font-medium text-[var(--tone-success-ink)]">
                                  {t.parent.mistakesAllMasteredInSubject}
                                </p>
                              ) : (
                                <>
                                  {weakItems.map((item) => (
                                    <div
                                      key={item.id}
                                      className="rounded-lg border border-[var(--surface-border)] bg-[var(--parent-card-sub)] p-2"
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="font-semibold text-[var(--ink-primary)]">
                                          {item.knowledgePoint}
                                        </span>
                                        <span
                                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                            item.masteryStatus === "unmastered"
                                              ? "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                                              : "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                                          }`}
                                        >
                                          {item.masteryStatus === "unmastered"
                                            ? t.parent.mistakesUnmasteredLabel
                                            : t.parent.mistakesReviewingLabel}
                                        </span>
                                      </div>
                                      {item.errorReason && (
                                        <p className="mt-1 line-clamp-2 text-[11px] text-[var(--ink-secondary)]">
                                          {item.errorReason}
                                        </p>
                                      )}
                                    </div>
                                  ))}
                                  {onContactTeacher && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleMistakeContactTeacher(
                                          sub.subject,
                                          weakItems.map((w) => w.knowledgePoint),
                                        )
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:bg-[var(--surface-hover)]"
                                    >
                                      <MessageSquareHeart className="h-3 w-3 text-[var(--role-primary)]" />
                                      <span>{t.parent.askSubjectTeacherBtn}</span>
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
                </div>
              )}
            </section>

            {/* Homework & Quiz Grades + Tiered Collapsible Groups & Subject Filter */}
            <section
              id="parent-assignments-section"
              className="parent-editorial-card rounded-2xl p-5"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ClipboardCheck className="h-5 w-5 text-[var(--role-primary)]" />
                  <h2 className="text-base font-bold text-[var(--ink-primary)]">
                    {t.parent.gradesFeedbackTitle}
                  </h2>
                </div>
              </div>

              {hub.assignments.length === 0 ? (
                <EmptyState illustration="assignments" title={t.parent.gradesNoAssignments} compact />
              ) : (
                <div className="space-y-3.5">
                  {/* Subject Filter Pills */}
                  {groupedHomework.subjects.length > 1 && (
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSelectedHomeworkSubject("all")}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                          selectedHomeworkSubject === "all"
                            ? "bg-[var(--parent-accent-bg)] text-[var(--parent-accent-ink)] shadow-2xs"
                            : "bg-[var(--parent-soft-pill)] text-[var(--parent-soft-pill-ink)] hover:bg-[var(--surface-hover)]"
                        }`}
                      >
                        {t.parent.homeworkFilterAllSubjects} ({hub.assignments.length})
                      </button>
                      {groupedHomework.subjects.map((sub) => {
                        const active = selectedHomeworkSubject === sub.key;
                        return (
                          <button
                            key={sub.key}
                            type="button"
                            onClick={() => setSelectedHomeworkSubject(sub.key)}
                            className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                              active
                                ? "bg-[var(--parent-accent-bg)] text-[var(--parent-accent-ink)] shadow-2xs"
                                : "bg-[var(--parent-soft-pill)] text-[var(--parent-soft-pill-ink)] hover:bg-[var(--surface-hover)]"
                            }`}
                          >
                            {pick(sub.labelZh, sub.labelEn)} ({sub.count})
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Tiered Collapsible Groups: Pending & Overdue, Returned, Completed */}
                  {(
                    [
                      {
                        key: "pending" as const,
                        title: t.parent.homeworkGroupPendingTitle,
                        items: groupedHomework.pendingAndOverdue,
                        badgeCls: "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
                      },
                      {
                        key: "returned" as const,
                        title: t.parent.homeworkGroupReturnedTitle,
                        items: groupedHomework.returned,
                        badgeCls: "bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]",
                      },
                      {
                        key: "completed" as const,
                        title: t.parent.homeworkGroupCompletedTitle,
                        items: groupedHomework.completed,
                        badgeCls: "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]",
                      },
                    ] as const
                  ).map((group) => {
                    const isOpen = expandedHomeworkGroups[group.key];
                    return (
                      <div
                        key={group.key}
                        className="k12-card-surface overflow-hidden rounded-xl"
                      >
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() =>
                            setExpandedHomeworkGroups((prev) => ({
                              ...prev,
                              [group.key]: !prev[group.key],
                            }))
                          }
                          className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-xs font-bold text-[var(--ink-primary)] transition hover:bg-[var(--parent-card-sub)] focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:outline-none"
                        >
                          <span className="inline-flex items-center gap-2">
                            <span>{group.title}</span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums ${group.badgeCls}`}
                            >
                              {group.items.length}
                            </span>
                          </span>
                          {isOpen ? (
                            <ChevronUp className="h-4 w-4 text-[var(--ink-muted)]" />
                          ) : (
                            <ChevronDown className="h-4 w-4 text-[var(--ink-muted)]" />
                          )}
                        </button>
                        {isOpen && (
                          <div className="space-y-2.5 border-t border-[var(--surface-border)] p-3">
                            {group.items.length === 0 ? (
                              <EmptyState
                                illustration="assignments"
                                title={t.parent.homeworkGroupEmpty}
                                compact
                              />
                            ) : (
                              group.items.map(renderAssignmentCard)
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Personal Classroom Behavior Points & Feedback (Privacy-Scoped to Bound Child Only) */}
            <section
              id="parent-behavior-section"
              data-testid="parent-behavior-section"
              className={`parent-editorial-card rounded-2xl p-5 transition ${
                highlightedEntityId === "parent-behavior-section"
                  ? "ring-2 ring-[var(--role-primary)]/40"
                  : ""
              }`}
            >
              <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Award className="h-5 w-5 text-[var(--role-primary)]" />
                    <h2 className="text-base font-bold text-[var(--ink-primary)]">
                      {t.parent.behaviorPointsTitle}
                    </h2>
                  </div>
                  <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                    {t.parent.behaviorPointsPrivacyHint}
                  </p>
                </div>
                {behaviorData && (
                  <span className="shrink-0 rounded-full bg-[var(--parent-soft-pill)] px-2.5 py-0.5 text-xs font-bold text-[var(--parent-soft-pill-ink)] tabular-nums">
                    {behaviorData.totalPoints >= 0
                      ? `+${behaviorData.totalPoints}`
                      : behaviorData.totalPoints}
                  </span>
                )}
              </div>

              {behaviorLoading ? (
                <p className="text-xs text-[var(--ink-muted)]">{t.common.loading}</p>
              ) : behaviorError ? (
                <p className="rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3 py-2 text-xs text-[var(--tone-warning-ink)]">
                  {behaviorError}
                </p>
              ) : !behaviorData || behaviorData.logs.length === 0 ? (
                <p className="rounded-xl bg-[var(--parent-card-sub)] px-3.5 py-3 text-xs text-[var(--ink-muted)]">
                  {t.parent.behaviorEmptyHint}
                </p>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] p-2.5">
                      <p className="text-[11px] text-[var(--ink-secondary)]">
                        {t.parent.behaviorTotalPointsLabel}
                      </p>
                      <p className="mt-0.5 text-lg font-bold text-[var(--ink-primary)] tabular-nums">
                        {behaviorData.totalPoints >= 0
                          ? `+${behaviorData.totalPoints}`
                          : behaviorData.totalPoints}
                      </p>
                    </div>
                    <div className="rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] p-2.5">
                      <p className="text-[11px] text-[var(--tone-success-ink)]">
                        {t.parent.behaviorPositiveCountLabel}
                      </p>
                      <p className="mt-0.5 text-lg font-bold text-[var(--tone-success-ink)] tabular-nums">
                        {behaviorData.positiveCount}
                      </p>
                    </div>
                    <div className="rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-2.5">
                      <p className="text-[11px] text-[var(--tone-warning-ink)]">
                        {t.parent.behaviorNeedsWorkCountLabel}
                      </p>
                      <p className="mt-0.5 text-lg font-bold text-[var(--tone-warning-ink)] tabular-nums">
                        {behaviorData.needsWorkCount}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {behaviorData.logs.slice(0, 8).map((log) => {
                      const isPositive = log.category === "positive";
                      const deltaLabel = log.delta >= 0 ? `+${log.delta}` : String(log.delta);
                      return (
                        <div
                          key={log.id}
                          className="rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-3 py-2.5 text-xs"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="font-semibold text-[var(--ink-primary)]">
                                {pick(log.labelZh, log.labelEn || log.labelZh)}
                              </p>
                              {log.comment && (
                                <p className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
                                  {log.comment}
                                </p>
                              )}
                              <p className="mt-1 text-[10px] text-[var(--ink-muted)] tabular-nums">
                                {log.teacherName ? `${log.teacherName} · ` : ""}
                                {formatLocalDateTime(log.createdAt, locale)}
                              </p>
                            </div>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                                isPositive
                                  ? "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                                  : "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                              }`}
                            >
                              {isPositive ? deltaLabel : t.parent.behaviorNeedsWorkTag}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>

            {/* AI Tutor Read-Only Review & Safety Guardrail Section */}
            <TutorReviewSection
              studentId={hub.child.studentId}
              studentName={hub.child.displayName}
              variant="parent"
              locale={locale}
            />
          </div>
        </div>
        </ContentFadeIn>
      ) : !hasLinkedChild ? (
        <ParentUnlinkedGuard onChildLinked={onChildLinked} />
      ) : null}
      {!hub && inlineAiBar}
    </div>
  );
}
