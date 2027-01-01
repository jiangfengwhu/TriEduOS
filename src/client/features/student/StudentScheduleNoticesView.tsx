import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  CalendarDays,
  CheckCircle2,
  Download,
  Heart,
} from "lucide-react";
import type {
  AnnouncementItem,
  StudentEncouragementsResponse,
  StudentTimetableSlot,
} from "@shared/types";
import { acknowledgeAnnouncement } from "@/api";
import { getScrollBehavior } from "@/lib/scroll-behavior";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Seal } from "@/components/ui/seal";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tally } from "@/components/ui/tally";
import { ClassCommentThread } from "@/features/shared/ClassCommentThread";
import { AnnouncementFormCard } from "@/features/shared/AnnouncementFormCard";
import { downloadIcsFile, generateTimetableIcs } from "@/lib/ics-export";
import type { PendingEntityFocus } from "@/lib/agent-store";
import { formatShortMonthDayTime } from "@/lib/datetime";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import { useI18n } from "@/i18n/context";
import {
  ENCOURAGEMENT_HIGHLIGHT_DURATION_MS,
  evaluateTimetableSchedule,
  resolveEncouragementFocusTarget,
  useMinuteClock,
  type EncouragementFocusResolution,
  type StudentNotificationFocus,
  type StudentScheduleSectionFocus,
} from "./shared";
import {
  useGlobalAssistantExamLocked,
  useRegisterAssistantContext,
} from "@/features/agent/GlobalAssistantContext";
import { buildStudentScheduleNoticesAssistantContextPatch } from "./studentViewAssistantContext";

export interface StudentScheduleNoticesViewProps {
  timetable: StudentTimetableSlot[];
  announcements: AnnouncementItem[];
  encouragements: StudentEncouragementsResponse | null;
  classId?: string | null;
  isExamLocked?: boolean;
  notificationFocus?: StudentNotificationFocus | null;
  onClearNotificationFocus?: () => void;
  sectionFocus?: StudentScheduleSectionFocus | null;
  onClearSectionFocus?: () => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: () => void;
  onRefreshHub?: () => void;
}

const WEEKDAYS: Array<{ key: "Mon" | "Tue" | "Wed" | "Thu" | "Fri"; label: string }> = [
  { key: "Mon", label: "周一" },
  { key: "Tue", label: "周二" },
  { key: "Wed", label: "周三" },
  { key: "Thu", label: "周四" },
  { key: "Fri", label: "周五" },
];

export function StudentScheduleNoticesView({
  timetable,
  announcements,
  encouragements,
  classId,
  isExamLocked,
  notificationFocus,
  onClearNotificationFocus,
  sectionFocus,
  onClearSectionFocus,
  pendingEntityFocus,
  onClearEntityFocus,
  onRefreshHub,
}: StudentScheduleNoticesViewProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const { guardWrite } = useRoleSandboxWriteGuard("学生");
  const assistantExamLocked = useGlobalAssistantExamLocked();
  const effectiveExamLocked = Boolean(isExamLocked ?? assistantExamLocked);
  const now = useMinuteClock();
  const [ackedIds, setAckedIds] = useState<Record<string, boolean>>({});
  const [selectedAnnouncementId, setSelectedAnnouncementId] = useState<string | null>(null);
  const [highlightedTarget, setHighlightedTarget] = useState<EncouragementFocusResolution | null>(
    null,
  );
  const [highlightedSection, setHighlightedSection] = useState<"announcements" | null>(null);
  const announcementsSectionRef = useRef<HTMLDivElement | null>(null);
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
        node.scrollIntoView({ behavior: getScrollBehavior(node), block: "center" });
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
  }, [notificationFocus, allHighlights, allRecentEncouragements, onClearNotificationFocus]);

  useEffect(() => {
    if (!sectionFocus) return;
    if (sectionFocus.section === "timetable") {
      onClearSectionFocus?.();
      return;
    }

    const isAnnouncements = sectionFocus.section === "announcements";
    if (isAnnouncements) {
      setHighlightedTarget(null);
      setHighlightedSection("announcements");
    } else {
      setHighlightedSection(null);
      setHighlightedTarget({ mode: "wall", itemId: null });
    }

    const scrollTarget = () => {
      const node = isAnnouncements
        ? announcementsSectionRef.current
        : encouragementWallRef.current;
      if (node && typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: getScrollBehavior(node), block: "center" });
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
      if (isAnnouncements) {
        setHighlightedSection(null);
      } else {
        setHighlightedTarget(null);
      }
      onClearSectionFocus?.();
    }, ENCOURAGEMENT_HIGHLIGHT_DURATION_MS);

    return () => {
      if (rafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
      }
      clearTimeout(timer);
    };
  }, [sectionFocus, onClearSectionFocus]);

  useEffect(() => {
    if (!pendingEntityFocus || pendingEntityFocus.tab !== "schedule") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (
      pendingEntityFocus.entityType === "announcement" ||
      pendingEntityFocus.subtab === "announcements"
    ) {
      if (pendingEntityFocus.entityId) {
        setSelectedAnnouncementId(pendingEntityFocus.entityId);
      }
      setHighlightedSection("announcements");
      const node = announcementsSectionRef.current;
      if (node && typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: getScrollBehavior(node), block: "center" });
      }
      timer = setTimeout(() => {
        setHighlightedSection(null);
      }, ENCOURAGEMENT_HIGHLIGHT_DURATION_MS);
    } else if (
      pendingEntityFocus.entityType === "encouragement" ||
      pendingEntityFocus.subtab === "encouragements"
    ) {
      const resolved = resolveEncouragementFocusTarget(
        pendingEntityFocus.entityId ?? null,
        allHighlights,
        allRecentEncouragements,
      );
      setHighlightedTarget(resolved);
      const node = encouragementWallRef.current;
      if (node && typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: getScrollBehavior(node), block: "center" });
      }
      timer = setTimeout(() => {
        setHighlightedTarget(null);
      }, ENCOURAGEMENT_HIGHLIGHT_DURATION_MS);
    }
    onClearEntityFocus?.();
    return () => {
      if (timer !== null) {
        clearTimeout(timer);
      }
    };
  }, [pendingEntityFocus, allHighlights, allRecentEncouragements, onClearEntityFocus]);

  const periodLabels = useMemo(() => {
    const seen = new Map<string, string>();
    for (const s of timetable) {
      if (!seen.has(s.periodLabel)) {
        seen.set(s.periodLabel, s.startTime);
      }
    }
    if (seen.size === 0) {
      return ["第 1 节", "第 2 节", "第 3 节", "第 4 节", "第 5 节"];
    }
    return Array.from(seen.entries())
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([label]) => label);
  }, [timetable]);

  const slotMap = useMemo(() => {
    const map = new Map<string, StudentTimetableSlot>();
    for (const slot of timetable) {
      map.set(`${slot.dayOfWeek}-${slot.periodLabel}`, slot);
    }
    return map;
  }, [timetable]);

  const liveSchedule = useMemo(
    () => evaluateTimetableSchedule(timetable, now),
    [now, timetable],
  );
  const weeklyPraiseCount = encouragements?.weeklyPraiseCount ?? 0;

  const scheduleAssistantContext = useMemo(() => {
    const isAcked = (ann: AnnouncementItem) => Boolean(ann.acknowledgedByMe || ackedIds[ann.id]);
    const unreadAnnouncements = announcements.filter((ann) => !isAcked(ann));
    const focusedAnnouncement =
      (selectedAnnouncementId
        ? announcements.find((ann) => ann.id === selectedAnnouncementId)
        : null) ??
      unreadAnnouncements[0] ??
      announcements[0] ??
      null;
    const additionalAnnouncements = announcements
      .filter((ann) => ann.id !== focusedAnnouncement?.id)
      .slice(0, 2)
      .map((ann) => ({
        id: ann.id,
        title: ann.titleZh || ann.titleEn || "班级通知",
        acknowledged: isAcked(ann),
      }));
    const liveScheduleLabel = liveSchedule.isWeekend
      ? `今天是${liveSchedule.todayLabel}（周末无排课）`
      : liveSchedule.ongoingSlot
        ? `正在上课：${liveSchedule.ongoingSlot.subject}`
        : liveSchedule.nextSlot
          ? `下一节：${liveSchedule.nextSlot.subject}（${liveSchedule.nextSlot.startTime}）`
          : null;
    const classNameLabel = timetable[0]?.className || null;

    return buildStudentScheduleNoticesAssistantContextPatch({
      classId: classId ?? null,
      classNameLabel,
      isExamLocked: effectiveExamLocked,
      timetableSlotCount: timetable.length,
      liveScheduleLabel,
      totalAnnouncements: announcements.length,
      unreadAnnouncementCount: unreadAnnouncements.length,
      focusedAnnouncement: focusedAnnouncement
        ? {
            id: focusedAnnouncement.id,
            title: focusedAnnouncement.titleZh || focusedAnnouncement.titleEn || "班级通知",
            authorName: focusedAnnouncement.authorName,
            acknowledged: isAcked(focusedAnnouncement),
          }
        : null,
      additionalAnnouncements,
      weeklyPraiseCount,
      totalPraiseCount: encouragements?.totalPraiseCount ?? 0,
      recentEncouragementCount: allRecentEncouragements.length,
    });
  }, [
    ackedIds,
    allRecentEncouragements.length,
    announcements,
    classId,
    effectiveExamLocked,
    encouragements?.totalPraiseCount,
    liveSchedule.isWeekend,
    liveSchedule.nextSlot,
    liveSchedule.ongoingSlot,
    liveSchedule.todayLabel,
    selectedAnnouncementId,
    timetable,
    weeklyPraiseCount,
  ]);
  useRegisterAssistantContext(scheduleAssistantContext, "view");

  const handleAck = async (id: string) => {
    if (!guardWrite("确认公告已读回执")) return;
    try {
      await acknowledgeAnnouncement(id);
      setAckedIds((prev) => ({ ...prev, [id]: true }));
      toast.success("已提交公告已读回执");
      onRefreshHub?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交回执失败");
    }
  };

  return (
    <div className="flex flex-col gap-6" data-student-view="schedule">
      {/* 顶部纸眉 */}
      <Paper stock="paper" rules="none" seed="student-schedule-header" className="p-6">
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 font-hand text-2xl font-bold text-ink">
            <CalendarDays className="size-5 text-ink-you" />
            <span>五日周课表、班级公告与鼓励墙</span>
          </h2>
          <p className="text-sm text-ink-muted">
            查看每日课程与临时调代课印章，统一确认班级公告已读回执并回顾老师与家长的正向鼓励
          </p>
        </div>
      </Paper>

      {/* 五日素纸周课表 */}
      <Paper stock="paper" rules="none" seed="student-weekly-timetable" className="space-y-4 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-hand text-xl font-bold text-ink">周一至周五课程表</h2>
            {liveSchedule.isWeekend ? (
              <Badge variant="outline" data-testid="schedule-weekend-badge">
                今天是{liveSchedule.todayLabel} · 周末无排课
              </Badge>
            ) : liveSchedule.ongoingSlot ? (
              <Badge
                variant="outline"
                data-testid="schedule-live-status-badge"
                className="border-emerald-700/40 bg-emerald-50 text-emerald-900 dark:border-green/50 dark:bg-emerald-950/80 dark:text-emerald-200"
              >
                正在上课：{liveSchedule.ongoingSlot.subject}
              </Badge>
            ) : liveSchedule.nextSlot ? (
              <Badge variant="outline" data-testid="schedule-live-status-badge">
                下一节：{liveSchedule.nextSlot.subject}（{liveSchedule.nextSlot.startTime}）
              </Badge>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {timetable.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="student-timetable-export-ics"
                onClick={() => {
                  const ics = generateTimetableIcs(
                    timetable.map((slot) => ({
                      id: slot.id,
                      dayOfWeek: slot.dayOfWeek,
                      periodLabel: slot.periodLabel,
                      startTime: slot.startTime,
                      endTime: slot.endTime,
                      subject: slot.subject,
                      room: slot.room,
                      teacherName: slot.teacherName,
                      className: slot.className,
                    })),
                    { calendarName: "TriEduOS 学生周课表", locale: "zh-CN" },
                  );
                  downloadIcsFile("student-weekly-timetable.ics", ics);
                  toast.success("已导出周课表日历 (.ics)");
                }}
              >
                <Download className="size-3.5" />
                <span>导出 .ics</span>
              </Button>
            ) : null}
            <Stamp text={isEn ? "WEEKLY" : "周课表"} shape="rect" ink="ink-you" w={78} h={28} tilt={-2} seed="week-stamp" />
          </div>
        </div>

        <ScrollCueContainer
          direction="horizontal"
          showHorizontalHint
          hintLabel="左右滑动查看完整课表"
        >
          <Table
            className="lg:w-full lg:table-fixed"
            containerClassName="m-0 w-full overflow-x-visible p-0"
          >
            <TableHeader>
              <TableRow>
                <TableHead className="w-16 whitespace-nowrap lg:w-[100px] lg:px-2">节次</TableHead>
                {WEEKDAYS.map((day) => {
                  const isToday = day.key === liveSchedule.todayKey;
                  return (
                    <TableHead
                      key={day.key}
                      data-testid={`timetable-head-${day.key}`}
                      data-today-column={isToday ? "true" : "false"}
                      className={`lg:px-2 ${isToday ? "bg-green/10 font-bold text-green" : ""}`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span>{day.label}</span>
                        {isToday ? (
                          <Badge
                            variant="outline"
                            className="border-emerald-700/40 bg-emerald-50 px-1.5 py-0 text-xs text-emerald-900 dark:border-green/50 dark:bg-emerald-950/80 dark:text-emerald-200"
                          >
                            今天
                          </Badge>
                        ) : null}
                      </div>
                    </TableHead>
                  );
                })}
              </TableRow>
            </TableHeader>
            <TableBody>
              {periodLabels.map((period) => (
                <TableRow key={period}>
                  <TableCell className="font-hand font-bold whitespace-nowrap lg:px-2">{period}</TableCell>
                  {WEEKDAYS.map((day) => {
                    const isToday = day.key === liveSchedule.todayKey;
                    const slot = slotMap.get(`${day.key}-${period}`);
                    if (!slot) {
                      return (
                        <TableCell
                          key={day.key}
                          className={`text-xs text-ink-muted lg:px-2 ${isToday ? "bg-green/5" : ""}`}
                        >
                          —
                        </TableCell>
                      );
                    }
                    const meta = liveSchedule.slotStatusMap.get(slot.id);
                    const isOngoing = meta?.phase === "ongoing";
                    const isNext = meta?.phase === "next";
                    const isFinished = meta?.phase === "finished";
                    return (
                      <TableCell
                        key={day.key}
                        className={`min-w-36 align-top lg:min-w-0 lg:px-2 lg:whitespace-normal ${isToday ? "bg-green/5" : ""}`}
                      >
                        <Paper
                          stock="slip"
                          seed={`cell-${slot.id}`}
                          data-testid={`timetable-slot-${slot.id}`}
                          data-slot-status={meta?.phase ?? "other_day"}
                          className={`min-w-0 space-y-1 p-2.5 transition-colors ${
                            isOngoing
                              ? "border-l-4 border-l-green bg-green/10 ring-1 ring-green/40"
                              : isNext
                                ? "border-l-4 border-l-ink-you/65 bg-paper"
                                : isFinished
                                  ? "opacity-70"
                                  : ""
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-1">
                            <span className="min-w-0 break-words font-hand text-sm font-bold text-ink">
                              {slot.subject}
                            </span>
                            {slot.overrideType ? (
                              <Badge
                                disableInk
                                variant="outline"
                                size="sm"
                                title={
                                  slot.overrideReason?.trim()
                                    ? `${slot.overrideType === "cancelled" ? (isEn ? "Cancelled" : "已停课") : isEn ? "Shifted" : "已调代课"} · ${slot.overrideReason.trim()}`
                                    : slot.overrideType === "cancelled"
                                      ? isEn
                                        ? "Cancelled"
                                        : "已停课"
                                      : isEn
                                        ? "Shifted"
                                        : "已调代课"
                                }
                                className={`h-5 w-fit shrink-0 px-1.5 font-sans text-xs font-semibold leading-none ${
                                  slot.overrideType === "cancelled"
                                    ? "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-700 dark:bg-rose-950/80 dark:text-rose-200"
                                    : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/80 dark:text-amber-200"
                                }`}
                              >
                                {slot.overrideType === "cancelled"
                                  ? isEn
                                    ? "Cancelled"
                                    : "已停课"
                                  : isEn
                                    ? "Shifted"
                                    : "已调代课"}
                              </Badge>
                            ) : isOngoing ? (
                              <Badge
                                variant="secondary"
                                className="shrink-0 border-green/40 bg-green/20 px-1.5 py-0 text-xs text-green"
                              >
                                正在上课
                              </Badge>
                            ) : isNext ? (
                              <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-xs text-ink-you">
                                下一节
                              </Badge>
                            ) : null}
                          </div>
                          <p className="text-xs text-ink-muted">
                            {slot.startTime}-{slot.endTime}
                          </p>
                          <p className="text-xs text-ink-soft">
                            {slot.overrideTeacherName || slot.teacherName || "任课老师"} ·{" "}
                            {slot.room || "本班"}
                          </p>
                          {(isOngoing || isNext) && meta?.detail ? (
                            <div className="space-y-1 pt-0.5">
                              <p
                                className={`text-xs font-medium ${
                                  isOngoing ? "text-green" : "text-ink-muted"
                                }`}
                              >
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
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ScrollCueContainer>
      </Paper>

      {/* 班级公告 + 课堂闪光点与鼓励墙（全站唯一完整承载区） */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div
          ref={announcementsSectionRef}
          data-testid="student-announcements-section"
          data-highlighted={highlightedSection === "announcements" ? "true" : "false"}
          className={`rounded-md transition-colors duration-300 lg:col-span-7 ${
            highlightedSection === "announcements" ? "ring-2 ring-marker/70 bg-marker/5 p-1.5" : ""
          }`}
        >
          <Paper stock="paper" seed="student-all-announcements" className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
                <Bell className="size-4 text-marker" />
                <span>班级公告与已读回执</span>
              </h2>
              <Badge variant="outline">{announcements.length} 条</Badge>
            </div>

            {announcements.length === 0 ? (
              <Empty>
                <EmptyMedia pose="sleep" size={82} seed="student-ann-empty-mascot" />
                <EmptyHeader>
                  <EmptyTitle>暂无班级公告</EmptyTitle>
                  <EmptyDescription>老师发布新通知后会第一时间贴在这里。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="space-y-3">
                {announcements.map((ann) => {
                  const acked = Boolean(ann.acknowledgedByMe || ackedIds[ann.id]);
                  return (
                    <Paper
                      key={ann.id}
                      stock="slip"
                      seed={`sched-ann-${ann.id}`}
                      className="space-y-2 p-4"
                      onClick={() => setSelectedAnnouncementId(ann.id)}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-hand text-base font-bold text-ink">
                            {ann.titleZh}
                          </span>
                          {ann.isPinned ? <Badge variant="secondary">置顶</Badge> : null}
                        </div>
                        <span className="text-xs text-ink-muted">
                          {formatShortMonthDayTime(ann.publishedAt, "灵活安排")}
                        </span>
                      </div>
                      <p className="text-sm leading-relaxed text-ink-soft">{ann.bodyZh}</p>
                      {ann.form ? (
                        <div className="pt-1">
                          <AnnouncementFormCard
                            announcementId={ann.id}
                            form={ann.form}
                            onSubmitted={() => onRefreshHub?.()}
                          />
                        </div>
                      ) : null}
                      <div className="flex items-center justify-between pt-1">
                        <span className="text-xs text-ink-muted">
                          发布人：{ann.authorName || "班主任"}
                        </span>
                        {acked ? (
                          <Badge variant="outline" className="gap-1 text-green">
                            <CheckCircle2 className="size-3.5" />
                            已提交回执
                          </Badge>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => void handleAck(ann.id)}
                          >
                            我已阅读回执
                          </Button>
                        )}
                      </div>
                      <div className="pt-2">
                        <ClassCommentThread
                          key={`announcement-${ann.id}`}
                          targetType="announcement"
                          targetId={ann.id}
                          variant="student"
                          title="公告追问"
                          defaultExpanded={false}
                          initialAllowComments={ann.allowComments ?? true}
                          guardWrite={guardWrite}
                          testIdPrefix={`student-ann-comments-${ann.id}`}
                        />
                      </div>
                    </Paper>
                  );
                })}
              </div>
            )}
          </Paper>
        </div>

        <div
          ref={encouragementWallRef}
          data-testid="student-encouragement-wall"
          data-highlighted={highlightedTarget?.mode === "wall" ? "true" : "false"}
          className={`rounded-md transition-colors duration-300 lg:col-span-5 ${
            highlightedTarget?.mode === "wall" ? "ring-2 ring-red/70 bg-red/5 p-1.5" : ""
          }`}
        >
          <Paper stock="index-card" rules="none" seed="student-schedule-highlights" className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-1.5 font-hand text-xl font-bold text-ink">
                <Heart className="size-4 text-red" />
                <span>课堂闪光点与鼓励墙</span>
              </h2>
              <Seal
                variant="wax"
                text={`${encouragements?.totalPraiseCount ?? 0} UP`}
                tone="red"
                size={48}
                seed="sched-praise-seal"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              <span>本周课堂表扬正字计数</span>
              <Tally
                count={weeklyPraiseCount}
                size="sm"
                tone="red"
                seed="sched-praise-tally"
                data-testid="sched-praise-tally"
                className={weeklyPraiseCount === 0 ? "sr-only" : undefined}
              />
              {weeklyPraiseCount === 0 ? (
                <>
                  <span
                    data-testid="sched-praise-tally-zero"
                    aria-hidden="true"
                    className="inline-flex size-6 items-center justify-center rounded border border-dashed border-ink-muted/50 bg-paper-shade/40 font-mono text-xs text-ink-muted"
                  >
                    0
                  </span>
                  <span>本周 0 笔 · 积极发言点亮首笔</span>
                </>
              ) : null}
            </div>

            <div className="space-y-3">
              {allHighlights.map((item) => {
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
                    <StickyNote color="pink" seed={`sched-hl-${item.id}`} tilt={false}>
                      <StickyNoteTitle className="text-sm font-bold">
                        {item.labelZh}（+{item.delta}）
                      </StickyNoteTitle>
                      <StickyNoteContent className="text-xs leading-relaxed">
                        {item.comment || "课堂发言积极，解题思路清晰！"}
                      </StickyNoteContent>
                      <StickyNoteFooter className="text-xs text-ink-muted">
                        {item.teacherName} 老师 · {formatShortMonthDayTime(item.createdAt, "灵活安排")}
                      </StickyNoteFooter>
                    </StickyNote>
                  </div>
                );
              })}

              {allRecentEncouragements.map((enc) => {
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
                    <StickyNote color="yellow" seed={`sched-enc-${enc.id}`} tilt={false}>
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

              {allHighlights.length === 0 && allRecentEncouragements.length === 0 ? (
                <StickyNote color="yellow" seed="sched-hl-empty" tilt={false}>
                  <StickyNoteTitle className="text-sm font-bold">继续发光</StickyNoteTitle>
                  <StickyNoteContent className="text-xs leading-relaxed">
                    每一次认真听讲与积极举手，老师都会为你点亮课堂闪光点贴纸。
                  </StickyNoteContent>
                </StickyNote>
              ) : null}
            </div>
          </Paper>
        </div>
      </div>

      {/* 班级答疑讨论区：向老师与同学公开请教日常学习问题 */}
      {classId ? (
        <ClassCommentThread
          key={`class_qa-${classId}`}
          targetType="class_qa"
          targetId={classId}
          variant="student"
          title="班级答疑讨论区"
          subtitle="遇到课堂疑问或知识点困惑？发在这里，任课老师与同班同学都能一起解答。"
          defaultExpanded={false}
          guardWrite={guardWrite}
          testIdPrefix="student-class-qa"
        />
      ) : null}
    </div>
  );
}
