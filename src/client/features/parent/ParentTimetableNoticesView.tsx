import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  CalendarClock,
  CalendarDays,
  CheckCheck,
  ClipboardPlus,
  Download,
  Lock,
  XCircle,
} from "lucide-react";
import type {
  AnnouncementItem,
  LeaveDurationSlot,
  LeaveRequest,
  LeaveType,
  LinkedChildSummary,
  ParentChildHubResponse,
  StudentTimetableSlot,
} from "@shared/types";
import {
  cancelParentLeaveRequestApi,
  createParentLeaveRequestApi,
  listParentConferencesForChildApi,
} from "@/api";
import { getScrollBehavior } from "@/lib/scroll-behavior";
import {
  getDayOfWeekFromDateKey,
  getWeekDateKeys,
  mergeTimetableSlotsWithOverrides,
  resolveParentTodayDateKey,
  scopeParentHubForChild,
  type EffectiveTimetableSlot,
} from "@/lib/parent-hub";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { InlineTextAssistTrigger } from "@/features/agent/InlineTextAssistTrigger";
import { ClassCommentThread } from "@/features/shared/ClassCommentThread";
import { downloadIcsFile, generateTimetableIcs } from "@/lib/ics-export";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import {
  ParentNoticeAckCardList,
  relationshipLabel,
  useParentNoticeAck,
} from "./shared";
import { ParentConferenceSection } from "./ParentConferenceSection";
import {
  useParentViewAssistantContext,
  type ParentViewAssistantContextInput,
} from "./useParentViewAssistantContext";

export const LEAVE_TYPE_OPTIONS: Array<{ value: LeaveType; label: string }> = [
  { value: "sick", label: "病假" },
  { value: "personal", label: "事假" },
];

export const LEAVE_DURATION_OPTIONS: Array<{ value: LeaveDurationSlot; label: string }> = [
  { value: "full_day", label: "全天" },
  { value: "morning", label: "上午" },
  { value: "afternoon", label: "下午" },
];

export const LEAVE_REASON_QUICK_CHIPS: readonly string[] = [
  "发烧/感冒就医",
  "复诊检查",
  "身体不适居家休息",
  "家中急事",
  "提前离校",
];

/**
 * 根据课程开始时间（HH:MM）推断请假时段：12:00 及以后为下午，之前为上午。
 */
export function resolveTimetableSlotLeaveDuration(
  startTime?: string | null,
): LeaveDurationSlot {
  const match = /^(\d{1,2}):/.exec((startTime ?? "").trim());
  if (!match) return "morning";
  const hour = Number(match[1]);
  return Number.isFinite(hour) && hour >= 12 ? "afternoon" : "morning";
}

/**
 * 将快捷事由芯片一键填入或去重追加至当前请假事由文本。
 */
export function applyLeaveReasonChip(currentReason: string, chip: string): string {
  const trimmed = currentReason.trim();
  if (!trimmed) return chip;
  if (trimmed.includes(chip)) return currentReason;
  return `${trimmed}，${chip}`;
}

export type ParentTimetableSection = "schedule" | "conference" | "notices";

export interface ParentTimetableSectionRequest {
  section: ParentTimetableSection;
  openLeaveDialog?: boolean;
  nonce: number;
}

export interface ParentTimetableNoticesViewProps {
  activeChild: LinkedChildSummary;
  hub: ParentChildHubResponse | null;
  leaveRequests: LeaveRequest[];
  leaveRequestsLoading?: boolean;
  onLeaveRequestsChanged?: (items: LeaveRequest[]) => void;
  onRefreshChildHub?: () => void;
  sharedAckedNoticeIds?: Record<string, boolean>;
  onMarkAckedNoticeIds?: (ids: string[]) => void;
  requestedSection?: ParentTimetableSectionRequest | null;
  onClearRequestedSection?: () => void;
  notificationFocus?: {
    targetEntityId: string | null;
    category?: string | null;
    nonce: number;
  } | null;
  onClearNotificationFocus?: () => void;
  pendingAgentPrefill?: PendingAgentPrefill | null;
  onClearPendingPrefill?: () => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: () => void;
}

const FOCUS_HIGHLIGHT_DURATION_MS = 4500;

const WEEKDAYS: Array<{ key: "Mon" | "Tue" | "Wed" | "Thu" | "Fri"; label: string }> = [
  { key: "Mon", label: "周一" },
  { key: "Tue", label: "周二" },
  { key: "Wed", label: "周三" },
  { key: "Thu", label: "周四" },
  { key: "Fri", label: "周五" },
];

const LEAVE_STATUS_META: Record<
  LeaveRequest["status"],
  { label: string; stamp: string; ink: "green" | "ink-you" | "red" | "ink" }
> = {
  pending: { label: "待班主任审批", stamp: "PENDING", ink: "ink-you" },
  approved: { label: "已批准请假", stamp: "APPROVED", ink: "green" },
  rejected: { label: "未通过", stamp: "DECLINED", ink: "red" },
  cancelled: { label: "已撤回", stamp: "CANCELLED", ink: "ink" },
};

export function ParentTimetableNoticesView({
  activeChild,
  hub,
  leaveRequests,
  leaveRequestsLoading = false,
  onLeaveRequestsChanged,
  onRefreshChildHub,
  sharedAckedNoticeIds,
  onMarkAckedNoticeIds,
  requestedSection,
  onClearRequestedSection,
  notificationFocus,
  onClearNotificationFocus,
  pendingAgentPrefill,
  onClearPendingPrefill,
  pendingEntityFocus,
  onClearEntityFocus,
}: ParentTimetableNoticesViewProps) {
  const { isSandbox, guardWrite } = useRoleSandboxWriteGuard("家长");
  const scopedHub = useMemo(
    () => scopeParentHubForChild(hub, activeChild.studentId),
    [activeChild.studentId, hub],
  );
  const enrolledClasses = useMemo(
    () => scopedHub?.enrolledClasses ?? [],
    [scopedHub?.enrolledClasses],
  );
  const todayDateKey = useMemo(
    () => resolveParentTodayDateKey(scopedHub?.todayDateKey),
    [scopedHub?.todayDateKey],
  );
  const todayDay = useMemo(() => getDayOfWeekFromDateKey(todayDateKey), [todayDateKey]);
  const weekDateKeys = useMemo(() => getWeekDateKeys(todayDateKey), [todayDateKey]);

  const [activeSection, setActiveSection] = useState<ParentTimetableSection>("schedule");
  const [openConferenceCount, setOpenConferenceCount] = useState<number>(0);
  const [highlightedConferenceId, setHighlightedConferenceId] = useState<string | null>(null);
  const [noticeFilter, setNoticeFilter] = useState<"all" | "unread" | "pinned">("all");
  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false);
  const [selectedClassId, setSelectedClassId] = useState<string>(
    () => enrolledClasses[0]?.id ?? "",
  );
  const [leaveType, setLeaveType] = useState<LeaveType>("sick");
  const [durationSlot, setDurationSlot] = useState<LeaveDurationSlot>("full_day");
  const [startDate, setStartDate] = useState(() => todayDateKey);
  const [endDate, setEndDate] = useState(() => todayDateKey);
  const [startDateDirty, setStartDateDirty] = useState(false);
  const [endDateDirty, setEndDateDirty] = useState(false);
  const [reason, setReason] = useState("");
  const [submittingLeave, setSubmittingLeave] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<LeaveRequest | null>(null);
  const [highlightedNoticeId, setHighlightedNoticeId] = useState<string | null>(null);
  const [highlightedLeaveId, setHighlightedLeaveId] = useState<string | null>(null);
  const noticeRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const leaveRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lastConsumedSectionNonceRef = useRef<number | null>(null);

  const pendingLeaveCount = useMemo(
    () => leaveRequests.filter((req) => req.status === "pending").length,
    [leaveRequests],
  );

  // 切换子女时清空分段、未提交请假弹窗、筛选与高亮状态，防止跨子女串台
  useEffect(() => {
    setActiveSection("schedule");
    setOpenConferenceCount(0);
    setHighlightedConferenceId(null);
    setNoticeFilter("all");
    setLeaveDialogOpen(false);
    setSelectedClassId("");
    setLeaveType("sick");
    setDurationSlot("full_day");
    setStartDateDirty(false);
    setEndDateDirty(false);
    setReason("");
    setCancelTarget(null);
    setHighlightedNoticeId(null);
    setHighlightedLeaveId(null);
  }, [activeChild.studentId]);

  // 预拉取当前子女可预约家长会场次数，用于顶部「家长会预约」分段实时角标
  useEffect(() => {
    let cancelled = false;
    if (!activeChild.studentId) return;
    listParentConferencesForChildApi(activeChild.studentId)
      .then((res) => {
        if (cancelled) return;
        const count = (res.conferences ?? []).filter((item) => item.event.status === "open").length;
        setOpenConferenceCount(count);
      })
      .catch(() => {
        if (!cancelled) setOpenConferenceCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [activeChild.studentId]);

  useEffect(() => {
    if (enrolledClasses.length === 0) {
      setSelectedClassId("");
      return;
    }
    if (!selectedClassId || !enrolledClasses.some((cls) => cls.id === selectedClassId)) {
      setSelectedClassId(enrolledClasses[0].id);
    }
  }, [enrolledClasses, selectedClassId]);

  // hub.todayDateKey 异步到达且用户尚未手工编辑时，同步服务端时区默认起止日期
  useEffect(() => {
    if (!startDateDirty) {
      setStartDate(todayDateKey);
    }
    if (!endDateDirty) {
      setEndDate(todayDateKey);
    }
  }, [todayDateKey, startDateDirty, endDateDirty]);

  const timetable: StudentTimetableSlot[] = useMemo(
    () => scopedHub?.timetable ?? [],
    [scopedHub?.timetable],
  );
  const announcements: AnnouncementItem[] = useMemo(
    () => scopedHub?.announcements ?? [],
    [scopedHub?.announcements],
  );

  const effectiveSlotsByDay = useMemo(() => {
    const byDay = new Map<string, EffectiveTimetableSlot[]>();
    for (const day of WEEKDAYS) {
      const baseSlots = timetable.filter((slot) => slot.dayOfWeek === day.key);
      const merged = mergeTimetableSlotsWithOverrides(
        baseSlots,
        scopedHub?.timetableOverrides,
        weekDateKeys[day.key],
      );
      byDay.set(day.key, merged);
    }
    return byDay;
  }, [scopedHub?.timetableOverrides, timetable, weekDateKeys]);

  const periodLabels = useMemo(() => {
    const seen = new Map<string, string>();
    for (const slots of effectiveSlotsByDay.values()) {
      for (const s of slots) {
        if (!seen.has(s.periodLabel)) {
          seen.set(s.periodLabel, s.startTime);
        }
      }
    }
    if (seen.size === 0) {
      return ["第 1 节", "第 2 节", "第 3 节", "第 4 节", "第 5 节"];
    }
    return Array.from(seen.entries())
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([label]) => label);
  }, [effectiveSlotsByDay]);

  const slotMap = useMemo(() => {
    const map = new Map<string, EffectiveTimetableSlot>();
    for (const [dayKey, slots] of effectiveSlotsByDay.entries()) {
      for (const slot of slots) {
        map.set(`${dayKey}-${slot.periodLabel}`, slot);
      }
    }
    return map;
  }, [effectiveSlotsByDay]);

  const {
    ackingNoticeId,
    batchAckingNotices: batchAcking,
    unreadAnnouncements,
    isAnnouncementAcked,
    handleAckSingleNotice: handleAckAnnouncement,
    handleAckAllNotices: handleAckAllAnnouncements,
  } = useParentNoticeAck({
    studentId: activeChild.studentId,
    announcements,
    guardWrite,
    onRefreshChildHub,
    sharedAckedIds: sharedAckedNoticeIds,
    onMarkAckedIds: onMarkAckedNoticeIds,
  });

  const filteredAnnouncements = useMemo(() => {
    return announcements.filter((ann) => {
      const isAcked = isAnnouncementAcked(ann);
      if (noticeFilter === "unread") return !isAcked;
      if (noticeFilter === "pinned") return Boolean(ann.isPinned);
      return true;
    });
  }, [announcements, isAnnouncementAcked, noticeFilter]);

  const timetableAssistantInput = useMemo<ParentViewAssistantContextInput>(() => {
    const resolvedClass =
      enrolledClasses.find((cls) => cls.id === selectedClassId) ?? enrolledClasses[0] ?? null;
    const focusedNotice =
      (highlightedNoticeId ? announcements.find((a) => a.id === highlightedNoticeId) : null) ??
      unreadAnnouncements[0] ??
      filteredAnnouncements[0] ??
      null;
    const additionalNotices = filteredAnnouncements
      .filter((a) => a.id !== focusedNotice?.id)
      .slice(0, 2)
      .map((a) => ({
        id: a.id,
        title: a.titleZh || a.titleEn || "班级通知",
        acknowledged: isAnnouncementAcked(a),
      }));
    const approvedCount = leaveRequests.filter((r) => r.status === "approved").length;
    const rejectedCount = leaveRequests.filter((r) => r.status === "rejected").length;
    const focusedLeave =
      (highlightedLeaveId ? leaveRequests.find((r) => r.id === highlightedLeaveId) : null) ??
      leaveRequests[0] ??
      null;

    return {
      view: "timetable",
      child: {
        studentId: activeChild.studentId,
        displayName: activeChild.displayName,
        className: activeChild.className,
        relationshipLabel: relationshipLabel(activeChild.relationship),
      },
      activeSection,
      classId: resolvedClass?.id ?? (selectedClassId || null),
      classNameLabel: resolvedClass?.className || activeChild.className || null,
      timetableSlotCount: timetable.length,
      unreadNoticeCount: unreadAnnouncements.length,
      totalNoticeCount: announcements.length,
      focusedNotice: focusedNotice
        ? {
            id: focusedNotice.id,
            title: focusedNotice.titleZh || focusedNotice.titleEn || "班级通知",
            isPinned: focusedNotice.isPinned,
            acknowledged: isAnnouncementAcked(focusedNotice),
          }
        : null,
      additionalNotices,
      leaveSummary: {
        total: leaveRequests.length,
        pending: pendingLeaveCount,
        approved: approvedCount,
        rejected: rejectedCount,
        latestStatusLabel: focusedLeave ? LEAVE_STATUS_META[focusedLeave.status]?.label : null,
      },
    };
  }, [
    activeChild.className,
    activeChild.displayName,
    activeChild.relationship,
    activeChild.studentId,
    activeSection,
    announcements,
    enrolledClasses,
    filteredAnnouncements,
    highlightedLeaveId,
    highlightedNoticeId,
    isAnnouncementAcked,
    leaveRequests,
    pendingLeaveCount,
    selectedClassId,
    timetable.length,
    unreadAnnouncements,
  ]);
  useParentViewAssistantContext(timetableAssistantInput);

  // 深链与通知聚焦：等待当前子女切片数据就绪后精准滚动并短暂高亮目标公告或请假记录
  const lastConsumedPrefillNonceRef = useRef<number | null>(null);
  const lastConsumedFocusNonceRef = useRef<number | null>(null);

  // 消费来自 Agent 的「请假申请」与「公告回执」预填草稿（严格校验目标子女 ID 防止跨子女串台）
  useEffect(() => {
    if (!pendingAgentPrefill) return;
    if (
      pendingAgentPrefill.formKey !== "leave_request" &&
      pendingAgentPrefill.formKey !== "announcement_ack"
    ) {
      return;
    }
    const params = pendingAgentPrefill.draftParams ?? {};
    const targetStudentId = (
      pendingAgentPrefill.studentId ||
      (typeof params.studentId === "string" ? params.studentId : "") ||
      (typeof params.childStudentId === "string" ? params.childStudentId : "")
    ).trim();
    if (targetStudentId && targetStudentId !== activeChild.studentId) {
      return;
    }
    if (lastConsumedPrefillNonceRef.current === pendingAgentPrefill.nonce) return;
    lastConsumedPrefillNonceRef.current = pendingAgentPrefill.nonce;

    const readStr = (key: string): string => {
      const val = params[key];
      return typeof val === "string" ? val.trim() : "";
    };

    if (pendingAgentPrefill.formKey === "leave_request") {
      const rawType = readStr("leaveType") || readStr("type");
      const nextLeaveType: LeaveType = rawType === "personal" ? "personal" : "sick";
      const rawDuration = readStr("durationSlot") || readStr("duration");
      const nextDuration: LeaveDurationSlot =
        rawDuration === "morning" || rawDuration === "afternoon" || rawDuration === "full_day"
          ? rawDuration
          : "full_day";
      const nextStartDate = readStr("startDate") || readStr("date");
      const nextEndDate = readStr("endDate") || nextStartDate;
      const nextReason = readStr("reason") || readStr("note") || readStr("body");
      const targetClassId = (pendingAgentPrefill.classId || readStr("classId")).trim();

      setActiveSection("schedule");
      setLeaveType(nextLeaveType);
      setDurationSlot(nextDuration);
      if (/^\d{4}-\d{2}-\d{2}$/.test(nextStartDate)) {
        setStartDate(nextStartDate);
        setStartDateDirty(true);
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(nextEndDate)) {
        setEndDate(nextEndDate);
        setEndDateDirty(true);
      }
      if (nextReason) {
        setReason(nextReason);
      }
      if (targetClassId && enrolledClasses.some((cls) => cls.id === targetClassId)) {
        setSelectedClassId(targetClassId);
      }
      setLeaveDialogOpen(true);
      onClearPendingPrefill?.();
      return;
    }

    // announcement_ack: 自动切换至「通知回执」分段并高亮目标公告
    setActiveSection("notices");
    const targetAnnouncementId = readStr("announcementId") || readStr("entityId");
    if (targetAnnouncementId) {
      setNoticeFilter("all");
      setHighlightedNoticeId(targetAnnouncementId);
    } else {
      setNoticeFilter("unread");
    }
    onClearPendingPrefill?.();
  }, [activeChild.studentId, enrolledClasses, onClearPendingPrefill, pendingAgentPrefill]);

  // 消费来自 Agent 卡片/引用的实体聚焦（公告、请假记录或家长会场次）
  useEffect(() => {
    if (!pendingEntityFocus || pendingEntityFocus.tab !== "timetable") return;
    const targetStudentId = (
      pendingEntityFocus.childStudentId ||
      pendingEntityFocus.studentId ||
      ""
    ).trim();
    if (targetStudentId && targetStudentId !== activeChild.studentId) {
      return;
    }
    if (lastConsumedFocusNonceRef.current === pendingEntityFocus.nonce) return;
    lastConsumedFocusNonceRef.current = pendingEntityFocus.nonce;

    const targetId = pendingEntityFocus.entityId?.trim();
    const entityType = (pendingEntityFocus.entityType ?? "").trim().toLowerCase();
    if (entityType === "conference") {
      setActiveSection("conference");
      setHighlightedConferenceId(targetId || null);
      setHighlightedLeaveId(null);
      setHighlightedNoticeId(null);
    } else if (
      entityType === "leave" ||
      entityType === "leave_request" ||
      (targetId && leaveRequests.some((item) => item.id === targetId))
    ) {
      setActiveSection("schedule");
      if (targetId) {
        setHighlightedLeaveId(targetId);
      }
      setHighlightedNoticeId(null);
      setHighlightedConferenceId(null);
    } else if (targetId) {
      setActiveSection("notices");
      setNoticeFilter("all");
      setHighlightedNoticeId(targetId);
      setHighlightedLeaveId(null);
      setHighlightedConferenceId(null);
    }
    onClearEntityFocus?.();
  }, [activeChild.studentId, leaveRequests, onClearEntityFocus, pendingEntityFocus]);

  useEffect(() => {
    if (!notificationFocus) return;
    const targetId = notificationFocus.targetEntityId?.trim();
    const category = (notificationFocus.category ?? "").trim().toLowerCase();

    if (category === "conference") {
      setActiveSection("conference");
      setHighlightedConferenceId(targetId || null);
      setHighlightedNoticeId(null);
      setHighlightedLeaveId(null);
      const timer = setTimeout(() => {
        setHighlightedConferenceId(null);
        onClearNotificationFocus?.();
      }, FOCUS_HIGHLIGHT_DURATION_MS);
      return () => clearTimeout(timer);
    }

    if (!targetId) {
      if (category === "announcement") {
        setActiveSection("notices");
        onClearNotificationFocus?.();
      } else if (category === "attendance" || category === "leave") {
        setActiveSection("schedule");
        onClearNotificationFocus?.();
      }
      return undefined;
    }

    const matchedNotice = scopedHub ? announcements.find((ann) => ann.id === targetId) : undefined;
    if (matchedNotice || category === "announcement") {
      setActiveSection("notices");
      const isVisible = filteredAnnouncements.some((ann) => ann.id === targetId);
      if (matchedNotice && !isVisible && noticeFilter !== "all") {
        setNoticeFilter("all");
        return;
      }
      setHighlightedNoticeId(targetId);
      setHighlightedLeaveId(null);
      setHighlightedConferenceId(null);

      const timer = setTimeout(() => {
        setHighlightedNoticeId(null);
        onClearNotificationFocus?.();
      }, FOCUS_HIGHLIGHT_DURATION_MS);

      return () => clearTimeout(timer);
    }

    const matchedLeave = !leaveRequestsLoading
      ? leaveRequests.find((req) => req.id === targetId)
      : undefined;
    if (matchedLeave || category === "attendance" || category === "leave") {
      setActiveSection("schedule");
      setHighlightedLeaveId(targetId);
      setHighlightedNoticeId(null);
      setHighlightedConferenceId(null);

      const timer = setTimeout(() => {
        setHighlightedLeaveId(null);
        onClearNotificationFocus?.();
      }, FOCUS_HIGHLIGHT_DURATION_MS);

      return () => clearTimeout(timer);
    }
    return undefined;
  }, [
    announcements,
    filteredAnnouncements,
    leaveRequests,
    leaveRequestsLoading,
    noticeFilter,
    notificationFocus,
    onClearNotificationFocus,
    scopedHub,
  ]);

  // 切换至目标分段并渲染后，自动将高亮的公告或请假卡片滚动到可视区域中央
  useEffect(() => {
    if (activeSection !== "notices" || !highlightedNoticeId || typeof window === "undefined") {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      const node = noticeRefs.current[highlightedNoticeId];
      if (node && typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: getScrollBehavior(node), block: "center" });
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [activeSection, filteredAnnouncements, highlightedNoticeId]);

  useEffect(() => {
    if (activeSection !== "schedule" || !highlightedLeaveId || typeof window === "undefined") {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      const node = leaveRefs.current[highlightedLeaveId];
      if (node && typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: getScrollBehavior(node), block: "center" });
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [activeSection, highlightedLeaveId, leaveRequests]);

  const openLeaveDialogForDate = useCallback(
    (dateKey: string, slot: LeaveDurationSlot, targetClassId?: string | null) => {
      setStartDate(dateKey);
      setEndDate(dateKey);
      setStartDateDirty(true);
      setEndDateDirty(true);
      setDurationSlot(slot);
      if (targetClassId && enrolledClasses.some((cls) => cls.id === targetClassId)) {
        setSelectedClassId(targetClassId);
      } else if (!selectedClassId && enrolledClasses[0]?.id) {
        setSelectedClassId(enrolledClasses[0].id);
      }
      setLeaveDialogOpen(true);
    },
    [enrolledClasses, selectedClassId],
  );

  // 消费来自伴学手账总览的直达分段请求（例如点击「前往处理通知回执」或「补办请假」）
  useEffect(() => {
    if (!requestedSection) return;
    if (lastConsumedSectionNonceRef.current === requestedSection.nonce) return;
    lastConsumedSectionNonceRef.current = requestedSection.nonce;
    setActiveSection(requestedSection.section);
    if (requestedSection.openLeaveDialog) {
      openLeaveDialogForDate(todayDateKey, "full_day");
    }
    onClearRequestedSection?.();
  }, [onClearRequestedSection, openLeaveDialogForDate, requestedSection, todayDateKey]);

  const handleCreateLeave = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!reason.trim()) {
      toast.error("请简要填写请假事由");
      return;
    }
    if (!guardWrite("提交请假申请")) return;
    setSubmittingLeave(true);
    try {
      const targetClassId = selectedClassId || enrolledClasses[0]?.id;
      const res = await createParentLeaveRequestApi(activeChild.studentId, {
        classId: targetClassId,
        leaveType,
        durationSlot,
        startDate,
        endDate: endDate < startDate ? startDate : endDate,
        reason: reason.trim(),
      });
      onLeaveRequestsChanged?.([res.leaveRequest, ...leaveRequests]);
      setReason("");
      setStartDate(todayDateKey);
      setEndDate(todayDateKey);
      setStartDateDirty(false);
      setEndDateDirty(false);
      setLeaveDialogOpen(false);
      toast.success("请假条已递交班主任，等待审批");
      onRefreshChildHub?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交请假申请失败");
    } finally {
      setSubmittingLeave(false);
    }
  };

  const handleConfirmCancelLeave = async () => {
    if (!cancelTarget) return;
    if (!guardWrite("撤回请假申请")) {
      setCancelTarget(null);
      return;
    }
    try {
      const res = await cancelParentLeaveRequestApi(activeChild.studentId, cancelTarget.id);
      onLeaveRequestsChanged?.(
        leaveRequests.map((item) => (item.id === res.leaveRequest.id ? res.leaveRequest : item)),
      );
      toast.success("已撤回该请假申请");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "撤回请假失败");
    } finally {
      setCancelTarget(null);
    }
  };

  return (
    <div
      className="flex flex-col gap-6"
      data-parent-view="timetable"
      data-today-date-key={todayDateKey}
    >
      {/* 顶部纸眉与发起请假入口 */}
      <Paper stock="paper" rules="ruled" seed="parent-timetable-header" className="p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 font-hand text-2xl font-bold text-ink">
              <CalendarDays className="size-5 text-ink-you" />
              <span>{activeChild.displayName} 的五日课表、考勤请假与班级通知</span>
            </h2>
            <p className="text-sm text-ink-muted">
              方格纸课表自动标注临时调代课与停课印章；点击星期表头或课程格即可快速发起对应时段请假
            </p>
          </div>
          <Button
            type="button"
            className="print:hidden"
            onClick={() => openLeaveDialogForDate(todayDateKey, "full_day")}
          >
            <ClipboardPlus className="size-4" />
            <span>发起请假申请</span>
          </Button>
        </div>
      </Paper>

      {/* 顶部三段任务切换：课表与请假 / 家长会预约 / 通知回执 */}
      <Tabs
        value={activeSection}
        onValueChange={(value) => setActiveSection(value as ParentTimetableSection)}
        data-testid="parent-timetable-section-tabs"
        className="flex flex-col gap-5"
      >
        <TabsList className="print:hidden">
          <TabsTrigger value="schedule" data-testid="parent-timetable-tab-schedule">
            <CalendarDays className="size-4" />
            <span>课表与请假</span>
            {pendingLeaveCount > 0 ? (
              <Badge
                variant="secondary"
                className="ll-num ml-0.5 px-1.5 py-0 text-xs tabular-nums"
                data-testid="parent-timetable-badge-pending-leaves"
              >
                {pendingLeaveCount}
              </Badge>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="conference" data-testid="parent-timetable-tab-conference">
            <CalendarClock className="size-4" />
            <span>家长会预约</span>
            {openConferenceCount > 0 ? (
              <Badge
                variant="secondary"
                className="ll-num ml-0.5 px-1.5 py-0 text-xs tabular-nums"
                data-testid="parent-timetable-badge-open-conferences"
              >
                {openConferenceCount}
              </Badge>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="notices" data-testid="parent-timetable-tab-notices">
            <Bell className="size-4" />
            <span>通知回执</span>
            {unreadAnnouncements.length > 0 ? (
              <Badge
                variant="secondary"
                className="ll-num ml-0.5 px-1.5 py-0 text-xs tabular-nums"
                data-testid="parent-timetable-badge-unread-notices"
              >
                {unreadAnnouncements.length}
              </Badge>
            ) : null}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="schedule" className="flex flex-col gap-6">
          {/* 五日方格纸周课表（支持点击表头/课程单元格快速请假） */}
          <Paper
            stock="graph"
            rules="graph"
            seed={`parent-graph-timetable-${activeChild.studentId}`}
            className="space-y-4 p-5 sm:p-6"
          >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <h3 className="font-hand text-xl font-bold text-ink">周一至周五方格纸课表</h3>
            <p className="text-xs text-ink-muted print:hidden">
              轻点星期表头可申请当天全天请假，轻点上午/下午课程格可预填对应时段
            </p>
          </div>
          <div className="flex items-center gap-2">
            {timetable.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="print:hidden"
                data-testid="parent-timetable-export-ics"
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
                    {
                      calendarName: `${activeChild.displayName} 周课表`,
                      locale: "zh-CN",
                    },
                  );
                  downloadIcsFile(`timetable-${activeChild.studentId}.ics`, ics);
                  toast.success("已导出孩子周课表 (.ics)");
                }}
              >
                <Download className="size-3.5" />
                <span>导出 .ics</span>
              </Button>
            ) : null}
            <Stamp
              text="GRAPH WEEK"
              shape="rect"
              ink="ink-you"
              w={96}
              h={28}
              tilt={-2}
              seed="parent-tt-stamp"
            />
          </div>
        </div>

        <ScrollCueContainer
          direction="horizontal"
          showHorizontalHint
          hintLabel="左右滑动查看完整课表"
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-20">节次</TableHead>
                {WEEKDAYS.map((day) => {
                  const dateKey = weekDateKeys[day.key];
                  const isToday = day.key === todayDay;
                  return (
                    <TableHead
                      key={day.key}
                      data-date-key={dateKey}
                      data-is-today={isToday ? "true" : "false"}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        data-testid={`timetable-day-leave-${day.key}`}
                        data-leave-date={dateKey}
                        data-leave-slot="full_day"
                        aria-label={`为 ${day.label}（${dateKey}）发起全天请假`}
                        title={`点击为 ${day.label}（${dateKey}）发起全天请假`}
                        onClick={() => openLeaveDialogForDate(dateKey, "full_day")}
                        className="flex h-auto w-full justify-start gap-1.5 rounded-sm px-1 py-0.5 text-left font-normal text-ink transition-colors hover:bg-paper-shade/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring print:pointer-events-none"
                      >
                        <span>{day.label}</span>
                        <span className="ll-num text-xs font-normal tabular-nums text-ink-muted">
                          {dateKey.slice(5)}
                        </span>
                        {isToday ? (
                          <Badge variant="secondary" className="px-1.5 py-0 text-xs">
                            今日
                          </Badge>
                        ) : null}
                      </Button>
                    </TableHead>
                  );
                })}
              </TableRow>
            </TableHeader>
            <TableBody>
              {periodLabels.map((period) => (
                <TableRow key={period}>
                  <TableCell className="font-hand font-bold">{period}</TableCell>
                  {WEEKDAYS.map((day) => {
                    const dateKey = weekDateKeys[day.key];
                    const slot = slotMap.get(`${day.key}-${period}`);
                    if (!slot) {
                      return (
                        <TableCell key={day.key} className="text-xs text-ink-muted">
                          —
                        </TableCell>
                      );
                    }
                    const inferredDuration = resolveTimetableSlotLeaveDuration(slot.startTime);
                    const durationLabel = inferredDuration === "afternoon" ? "下午" : "上午";
                    return (
                      <TableCell key={day.key} className="min-w-32 align-top">
                        <Button
                          type="button"
                          variant="ghost"
                          data-testid={`timetable-slot-leave-${day.key}-${slot.id}`}
                          data-leave-date={dateKey}
                          data-leave-slot={inferredDuration}
                          aria-label={`针对 ${day.label} ${slot.subject}（${durationLabel}）发起请假`}
                          title={`点击针对 ${day.label} ${durationLabel}（${slot.subject}）发起请假`}
                          onClick={() =>
                            openLeaveDialogForDate(dateKey, inferredDuration, slot.classId)
                          }
                          className="block h-auto w-full rounded-sm p-0 text-left font-normal whitespace-normal transition-transform hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring print:pointer-events-none"
                        >
                          <Paper
                            stock="slip"
                            seed={`p-tt-${slot.id}`}
                            className="space-y-1 p-2.5 transition-colors hover:border-ink-you/60"
                          >
                            <div className="flex items-start justify-between gap-1">
                              <span className="font-hand text-sm font-bold text-ink">
                                {slot.subject}
                              </span>
                              {slot.overrideType ? (
                                <Stamp
                                  text={
                                    slot.overrideType === "cancelled"
                                      ? "CANCEL"
                                      : slot.overrideType === "substitute"
                                        ? "SUB"
                                        : "SHIFT"
                                  }
                                  shape="rect"
                                  ink="red"
                                  w={54}
                                  h={22}
                                  tilt={-3}
                                  seed={`p-ovr-${slot.id}`}
                                />
                              ) : null}
                            </div>
                            <p className="ll-num text-xs tabular-nums text-ink-muted">
                              {slot.startTime}-{slot.endTime}
                            </p>
                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-ink-soft">
                              <span className="truncate">
                                {slot.overrideTeacherName || slot.teacherName || "任课老师"}
                              </span>
                              <span className="whitespace-nowrap text-ink-muted">
                                {slot.room || "本班"}
                              </span>
                            </div>
                          </Paper>
                        </Button>
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ScrollCueContainer>
      </Paper>

      {/* 请假审批进度（移除重复考勤四宫格，宽幅展示审批状态） */}
      <Paper
        stock="paper"
        seed="parent-leave-list"
        className="space-y-4 p-5 sm:p-6"
        data-testid="parent-leave-progress-section"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <h3 className="font-hand text-xl font-bold text-ink">请假审批进度</h3>
            <p className="text-xs text-ink-muted">
              审批通过后将自动同步至班级考勤记录，也可随时在待审批阶段撤回
            </p>
          </div>
          <Badge variant="secondary">{leaveRequests.length} 条记录</Badge>
        </div>

        {leaveRequests.length === 0 ? (
          <Empty>
            <EmptyMedia doodle="heart" size={72} seed="parent-leave-empty-doodle" />
            <EmptyHeader>
              <EmptyTitle>暂无请假记录</EmptyTitle>
              <EmptyDescription>
                孩子近期全勤表现平稳，如有事假或病假需求，可直接点击上方课表日期或右上角「发起请假申请」。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {leaveRequests.map((req) => {
              const meta = LEAVE_STATUS_META[req.status] ?? LEAVE_STATUS_META.pending;
              const isHighlighted = highlightedLeaveId === req.id;
              return (
                <div
                  key={req.id}
                  ref={(el) => {
                    leaveRefs.current[req.id] = el;
                  }}
                  data-leave-id={req.id}
                  data-highlighted={isHighlighted ? "true" : undefined}
                  className={
                    isHighlighted
                      ? "rounded-sm ring-2 ring-marker ring-offset-2 ring-offset-paper"
                      : undefined
                  }
                >
                <Paper
                  stock="slip"
                  seed={`leave-card-${req.id}`}
                  className="space-y-2 p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-hand text-base font-bold text-ink">
                          {req.leaveType === "sick" ? "病假" : "事假"} · {req.startDate}
                          {req.endDate !== req.startDate ? ` 至 ${req.endDate}` : ""}
                        </span>
                        <Badge variant="outline" className="text-xs">
                          {meta.label}
                        </Badge>
                      </div>
                      <p className="text-sm text-ink-soft">{req.reason}</p>
                    </div>
                    <Stamp
                      text={meta.stamp}
                      shape="rect"
                      ink={meta.ink}
                      w={82}
                      h={26}
                      tilt={-2}
                      seed={`leave-stamp-${req.id}`}
                    />
                  </div>

                  {req.reviewNote ? (
                    <p className="text-xs text-ink-muted">班主任批复：{req.reviewNote}</p>
                  ) : null}

                  {req.status === "pending" ? (
                    <div className="flex justify-end pt-1 print:hidden">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 text-xs text-red"
                        onClick={() => setCancelTarget(req)}
                      >
                        <XCircle className="size-3.5" />
                        <span>撤回申请</span>
                      </Button>
                    </div>
                  ) : null}
                </Paper>
                </div>
              );
            })}
          </div>
        )}
          </Paper>
        </TabsContent>

        <TabsContent value="conference" className="flex flex-col gap-6">
          {/* 家长会与教师答疑预约（卡片列表、实时余量、原位选档与截止前原子改约） */}
          <ParentConferenceSection
            studentId={activeChild.studentId}
            studentName={activeChild.displayName}
            highlightedEventId={highlightedConferenceId}
            onOpenConferenceCountChange={setOpenConferenceCount}
          />
        </TabsContent>

        <TabsContent value="notices" className="flex flex-col gap-6">
          {/* 学校与班级通知列表（Tabs 筛选 + 一键全部确认已读回执） */}
          <Paper stock="paper" seed="parent-notices-sheet" className="space-y-4 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
            <Bell className="size-5 text-marker" />
            <span>学校与班级通知回执</span>
          </h3>

          <div className="flex flex-wrap items-center gap-2 print:hidden">
            {unreadAnnouncements.length > 0 ? (
              <Button
                type="button"
                size="sm"
                data-testid="timetable-ack-all-notices-btn"
                disabled={batchAcking}
                onClick={() => void handleAckAllAnnouncements()}
              >
                <CheckCheck className="size-3.5" />
                <span>
                  {batchAcking
                    ? "确认中..."
                    : `一键全部确认已读 (${unreadAnnouncements.length})`}
                </span>
              </Button>
            ) : null}

            <Tabs
              value={noticeFilter}
              onValueChange={(v) => setNoticeFilter(v as "all" | "unread" | "pinned")}
            >
              <TabsList>
                <TabsTrigger value="all">全部 ({announcements.length})</TabsTrigger>
                <TabsTrigger value="unread">待回执 ({unreadAnnouncements.length})</TabsTrigger>
                <TabsTrigger value="pinned">
                  置顶 ({announcements.filter((a) => a.isPinned).length})
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </div>

        {filteredAnnouncements.length === 0 ? (
          <p className="py-4 text-center text-sm text-ink-muted">
            当前筛选条件下暂无班级通知，一切井然有序。
          </p>
        ) : (
          <ParentNoticeAckCardList
            items={filteredAnnouncements}
            variant="full"
            isAcked={isAnnouncementAcked}
            ackingNoticeId={ackingNoticeId}
            batchAckingNotices={batchAcking}
            onAckSingle={handleAckAnnouncement}
            ackTestIdPrefix="timetable-ack-notice"
            highlightedNoticeId={highlightedNoticeId}
            studentUserId={activeChild.studentId}
            onFormSubmitted={onRefreshChildHub}
            onItemRef={(id, el) => {
              noticeRefs.current[id] = el;
            }}
            renderExtraFooter={(ann) => (
              <div className="pt-2 print:hidden">
                <ClassCommentThread
                  targetType="announcement"
                  targetId={ann.id}
                  variant="parent"
                  title="公告追问与老师回复"
                  defaultExpanded={false}
                  initialAllowComments={ann.allowComments ?? true}
                  guardWrite={guardWrite}
                  emptyHint="对通知时间或准备物品有疑问？可在这里温和追问老师。"
                  testIdPrefix={`parent-ann-comments-${ann.id}`}
                />
              </div>
            )}
          />
        )}
          </Paper>
        </TabsContent>
      </Tabs>

      {/* 发起请假申请 Dialog */}
      <Dialog open={leaveDialogOpen} onOpenChange={setLeaveDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-hand text-xl">
              为 {activeChild.displayName} 填写请假条
            </DialogTitle>
            <DialogDescription>
              递交后班主任将在教师端收到提醒，审批结果实时同步至您的伴学手账。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(e) => void handleCreateLeave(e)} className="space-y-4">
            {enrolledClasses.length > 1 ? (
              <div className="space-y-1.5">
                <Label htmlFor="leave-class-select">请假班级</Label>
                <Select value={selectedClassId} onValueChange={setSelectedClassId}>
                  <SelectTrigger id="leave-class-select" data-testid="leave-class-select">
                    <SelectValue placeholder="选择目标请假班级" />
                  </SelectTrigger>
                  <SelectContent>
                    {enrolledClasses.map((cls) => (
                      <SelectItem key={cls.id} value={cls.id}>
                        {cls.className}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label id="leave-type-label">请假类型</Label>
                <div
                  role="radiogroup"
                  aria-labelledby="leave-type-label"
                  data-testid="leave-type-segmented"
                  className="inline-flex w-full rounded-full border border-line-soft bg-paper-shade/60 p-0.5"
                >
                  {LEAVE_TYPE_OPTIONS.map((opt) => {
                    const selected = leaveType === opt.value;
                    return (
                      <Button
                        key={opt.value}
                        type="button"
                        variant="ghost"
                        role="radio"
                        aria-checked={selected}
                        data-testid={`leave-type-option-${opt.value}`}
                        onClick={() => setLeaveType(opt.value)}
                        className={`h-auto flex-1 rounded-full px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          selected
                            ? "bg-ink text-paper shadow-xs"
                            : "text-ink-soft hover:text-ink"
                        }`}
                      >
                        {opt.label}
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label id="leave-slot-label">请假时段</Label>
                <div
                  role="radiogroup"
                  aria-labelledby="leave-slot-label"
                  data-testid="leave-slot-segmented"
                  className="inline-flex w-full rounded-full border border-line-soft bg-paper-shade/60 p-0.5"
                >
                  {LEAVE_DURATION_OPTIONS.map((opt) => {
                    const selected = durationSlot === opt.value;
                    return (
                      <Button
                        key={opt.value}
                        type="button"
                        variant="ghost"
                        role="radio"
                        aria-checked={selected}
                        data-testid={`leave-slot-option-${opt.value}`}
                        onClick={() => setDurationSlot(opt.value)}
                        className={`h-auto flex-1 rounded-full px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          selected
                            ? "bg-ink text-paper shadow-xs"
                            : "text-ink-soft hover:text-ink"
                        }`}
                      >
                        {opt.label}
                      </Button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="leave-start-date">开始日期</Label>
                <Input
                  id="leave-start-date"
                  type="date"
                  value={startDate}
                  onChange={(e) => {
                    setStartDate(e.target.value);
                    setStartDateDirty(true);
                  }}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="leave-end-date">结束日期</Label>
                <Input
                  id="leave-end-date"
                  type="date"
                  value={endDate}
                  onChange={(e) => {
                    setEndDate(e.target.value);
                    setEndDateDirty(true);
                  }}
                  required
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="leave-reason-input">请假事由</Label>
                <InlineTextAssistTrigger
                  role="parent"
                  scenario="leave_reason"
                  value={reason}
                  onChange={setReason}
                  contextHint={`为 ${activeChild.displayName} 申请${leaveType === "sick" ? "病假" : "事假"}（${startDate} 至 ${endDate}）`}
                  testIdPrefix="parent-leave-reason-assist"
                />
              </div>
              <div
                className="flex flex-wrap items-center gap-1.5"
                data-testid="leave-reason-chips"
                aria-label="常用请假事由快捷选项"
              >
                {LEAVE_REASON_QUICK_CHIPS.map((chip, idx) => (
                  <Button
                    key={chip}
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-testid={`leave-reason-chip-${idx}`}
                    onClick={() => setReason((prev) => applyLeaveReasonChip(prev, chip))}
                    className="h-auto rounded-full border border-line-soft bg-paper-shade/60 px-2.5 py-1 text-xs font-normal text-ink-soft transition-colors hover:border-ink-you/60 hover:bg-paper hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {chip}
                  </Button>
                ))}
              </div>
              <Textarea
                id="leave-reason-input"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="可点击上方常用事由一键填入，或补充具体说明。"
                rows={3}
                required
              />
            </div>

            {isSandbox ? (
              <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
                <Lock className="size-3.5 shrink-0" />
                <span>只读沙盒模式下提交请假申请将被安全拦截。</span>
              </div>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setLeaveDialogOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={submittingLeave}>
                <span>{submittingLeave ? "递交中..." : "递交请假条"}</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 撤回请假二次确认 */}
      <AlertDialog
        open={Boolean(cancelTarget)}
        onOpenChange={(open) => {
          if (!open) setCancelTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="font-hand text-xl">确认撤回此请假申请？</AlertDialogTitle>
            <AlertDialogDescription>
              撤回后班主任将不再需要审批该条记录，您随时可以重新提交新的请假条。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>保留申请</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleConfirmCancelLeave()}>
              确认撤回
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
