import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarDays,
  ChevronUp,
  ClipboardPlus,
  Download,
  Lock,
  X,
  XCircle,
} from "lucide-react";
import type {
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
import { Checkbox } from "@/components/ui/checkbox";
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
import { Textarea } from "@/components/ui/textarea";
import { InlineTextAssistTrigger } from "@/features/agent/InlineTextAssistTrigger";
import { downloadIcsFile, generateTimetableIcs } from "@/lib/ics-export";
import {
  formatTimetablePeriod,
  formatTimetableSubject,
  normalizeTimetablePeriod,
} from "@/lib/timetable-format";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import { useI18n } from "@/i18n/context";
import { relationshipLabel } from "./shared";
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

export interface LeaveReasonQuickChip {
  label: string;
  leaveType: LeaveType;
}

export const LEAVE_REASON_QUICK_CHIPS: readonly LeaveReasonQuickChip[] = [
  { label: "发烧/感冒就医", leaveType: "sick" },
  { label: "复诊检查", leaveType: "sick" },
  { label: "身体不适居家休息", leaveType: "sick" },
  { label: "家中急事", leaveType: "personal" },
  { label: "提前离校", leaveType: "personal" },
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

export type ParentTimetableWeekdayKey = "Mon" | "Tue" | "Wed" | "Thu" | "Fri";

/**
 * 移动端日视图默认定位工作日：周一至周五直接定位今日，周末回退至周一。
 */
export function resolveDefaultTimetableWeekday(todayDay: string): ParentTimetableWeekdayKey {
  if (
    todayDay === "Mon" ||
    todayDay === "Tue" ||
    todayDay === "Wed" ||
    todayDay === "Thu" ||
    todayDay === "Fri"
  ) {
    return todayDay;
  }
  return "Mon";
}

const WEEKDAYS: Array<{ key: ParentTimetableWeekdayKey; label: string }> = [
  { key: "Mon", label: "周一" },
  { key: "Tue", label: "周二" },
  { key: "Wed", label: "周三" },
  { key: "Thu", label: "周四" },
  { key: "Fri", label: "周五" },
];

const LEAVE_STATUS_META: Record<
  LeaveRequest["status"],
  { label: string; stampZh: string; stampEn: string; ink: "green" | "ink-you" | "red" | "ink" }
> = {
  pending: { label: "待班主任审批", stampZh: "待审批", stampEn: "PENDING", ink: "ink-you" },
  approved: { label: "已批准请假", stampZh: "已批准", stampEn: "APPROVED", ink: "green" },
  rejected: { label: "未通过", stampZh: "未通过", stampEn: "DECLINED", ink: "red" },
  cancelled: { label: "已撤回", stampZh: "已撤回", stampEn: "CANCELLED", ink: "ink" },
};

export function ParentTimetableNoticesView({
  activeChild,
  hub,
  leaveRequests,
  leaveRequestsLoading = false,
  onLeaveRequestsChanged,
  onRefreshChildHub,
  requestedSection,
  onClearRequestedSection,
  notificationFocus,
  onClearNotificationFocus,
  pendingAgentPrefill,
  onClearPendingPrefill,
  pendingEntityFocus,
  onClearEntityFocus,
}: ParentTimetableNoticesViewProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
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
  const defaultSelectedDay = useMemo(
    () => resolveDefaultTimetableWeekday(todayDay),
    [todayDay],
  );

  const [mobileViewMode, setMobileViewMode] = useState<"day" | "week">("day");
  const [selectedDay, setSelectedDay] = useState<ParentTimetableWeekdayKey>(
    () => defaultSelectedDay,
  );
  const [selectedDayDirty, setSelectedDayDirty] = useState(false);

  const [leaveFormOpen, setLeaveFormOpen] = useState(false);
  const [isMultiDay, setIsMultiDay] = useState(false);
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
  const [highlightedLeaveId, setHighlightedLeaveId] = useState<string | null>(null);
  const leaveRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const leaveFormRef = useRef<HTMLDivElement | null>(null);
  const lastConsumedSectionNonceRef = useRef<number | null>(null);

  const pendingLeaveCount = useMemo(
    () => leaveRequests.filter((req) => req.status === "pending").length,
    [leaveRequests],
  );

  // 切换子女时清空未提交请假草稿与高亮状态，防止跨子女串台
  useEffect(() => {
    setLeaveFormOpen(false);
    setIsMultiDay(false);
    setSelectedClassId("");
    setLeaveType("sick");
    setDurationSlot("full_day");
    setStartDateDirty(false);
    setEndDateDirty(false);
    setReason("");
    setCancelTarget(null);
    setHighlightedLeaveId(null);
    setSelectedDayDirty(false);
  }, [activeChild.studentId]);

  useEffect(() => {
    if (!selectedDayDirty) {
      setSelectedDay(defaultSelectedDay);
    }
  }, [defaultSelectedDay, selectedDayDirty]);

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

  const periodRows = useMemo(() => {
    const seen = new Map<string, { key: string; label: string; startTime: string }>();
    for (const slots of effectiveSlotsByDay.values()) {
      for (const s of slots) {
        const normalized = normalizeTimetablePeriod(s.periodLabel, locale);
        const rowKey = normalized.key || s.periodLabel.trim();
        if (!seen.has(rowKey)) {
          seen.set(rowKey, {
            key: rowKey,
            label: normalized.label || s.periodLabel.trim(),
            startTime: s.startTime,
          });
        }
      }
    }
    if (seen.size === 0) {
      return [1, 2, 3, 4, 5].map((num) => ({
        key: `period:${num}`,
        label: isEn ? `P${num}` : `第${num}节`,
        startTime: "",
      }));
    }
    return Array.from(seen.values()).sort((a, b) => a.startTime.localeCompare(b.startTime));
  }, [effectiveSlotsByDay, isEn, locale]);

  const slotMap = useMemo(() => {
    const map = new Map<string, EffectiveTimetableSlot>();
    for (const [dayKey, slots] of effectiveSlotsByDay.entries()) {
      for (const slot of slots) {
        const normalized = normalizeTimetablePeriod(slot.periodLabel, locale);
        const rowKey = normalized.key || slot.periodLabel.trim();
        map.set(`${dayKey}-${rowKey}`, slot);
      }
    }
    return map;
  }, [effectiveSlotsByDay, locale]);

  const selectedDaySlots = useMemo(() => {
    const slots = effectiveSlotsByDay.get(selectedDay) ?? [];
    return [...slots].sort((a, b) => a.startTime.localeCompare(b.startTime));
  }, [effectiveSlotsByDay, selectedDay]);

  const selectedDayMeta = useMemo(
    () => WEEKDAYS.find((d) => d.key === selectedDay) ?? WEEKDAYS[0],
    [selectedDay],
  );

  const resolveSlotTeacherName = useCallback(
    (slot: EffectiveTimetableSlot) =>
      (isEn
        ? slot.overrideTeacherNameEn ||
          slot.overrideTeacherName ||
          slot.teacherNameEn ||
          slot.teacherName
        : slot.overrideTeacherName ||
          slot.teacherName ||
          slot.overrideTeacherNameEn ||
          slot.teacherNameEn) || (isEn ? "Teacher" : "任课老师"),
    [isEn],
  );

  const resolveSlotRoomLabel = useCallback(
    (slot: EffectiveTimetableSlot, withPrefix = false) => {
      const rawRoom = slot.room?.trim();
      if (!rawRoom) return isEn ? "Homeroom" : "本班";
      if (!withPrefix || isEn || rawRoom.startsWith("教室")) return rawRoom;
      return `教室 ${rawRoom}`;
    },
    [isEn],
  );

  const timetableAssistantInput = useMemo<ParentViewAssistantContextInput>(() => {
    const resolvedClass =
      enrolledClasses.find((cls) => cls.id === selectedClassId) ?? enrolledClasses[0] ?? null;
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
      activeSection: "schedule",
      classId: resolvedClass?.id ?? (selectedClassId || null),
      classNameLabel: resolvedClass?.className || activeChild.className || null,
      timetableSlotCount: timetable.length,
      unreadNoticeCount: 0,
      totalNoticeCount: 0,
      focusedNotice: null,
      additionalNotices: [],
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
    enrolledClasses,
    highlightedLeaveId,
    leaveRequests,
    pendingLeaveCount,
    selectedClassId,
    timetable.length,
  ]);
  useParentViewAssistantContext(timetableAssistantInput);

  // 深链与通知聚焦：等待当前子女切片数据就绪后精准滚动并短暂高亮目标请假记录
  const lastConsumedPrefillNonceRef = useRef<number | null>(null);
  const lastConsumedFocusNonceRef = useRef<number | null>(null);

  // 消费来自 Agent 的「请假申请」预填草稿（严格校验目标子女 ID 防止跨子女串台）
  useEffect(() => {
    if (!pendingAgentPrefill || pendingAgentPrefill.formKey !== "leave_request") return;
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

    setLeaveType(nextLeaveType);
    setDurationSlot(nextDuration);
    if (/^\d{4}-\d{2}-\d{2}$/.test(nextStartDate)) {
      setStartDate(nextStartDate);
      setStartDateDirty(true);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(nextEndDate)) {
      setEndDate(nextEndDate);
      setEndDateDirty(true);
      if (nextStartDate && nextEndDate !== nextStartDate) {
        setIsMultiDay(true);
      }
    }
    if (nextReason) {
      setReason(nextReason);
    }
    if (targetClassId && enrolledClasses.some((cls) => cls.id === targetClassId)) {
      setSelectedClassId(targetClassId);
    }
    setLeaveFormOpen(true);
    onClearPendingPrefill?.();
  }, [activeChild.studentId, enrolledClasses, onClearPendingPrefill, pendingAgentPrefill]);

  // 消费来自 Agent 卡片/引用的请假记录实体聚焦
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
    if (
      entityType === "leave" ||
      entityType === "leave_request" ||
      (targetId && leaveRequests.some((item) => item.id === targetId))
    ) {
      if (targetId) {
        setHighlightedLeaveId(targetId);
      }
    }
    onClearEntityFocus?.();
  }, [activeChild.studentId, leaveRequests, onClearEntityFocus, pendingEntityFocus]);

  useEffect(() => {
    if (!notificationFocus) return;
    const targetId = notificationFocus.targetEntityId?.trim();
    const category = (notificationFocus.category ?? "").trim().toLowerCase();

    if (!targetId) {
      if (category === "attendance" || category === "leave") {
        onClearNotificationFocus?.();
      }
      return undefined;
    }

    const matchedLeave = !leaveRequestsLoading
      ? leaveRequests.find((req) => req.id === targetId)
      : undefined;
    if (matchedLeave || category === "attendance" || category === "leave") {
      setHighlightedLeaveId(targetId);

      const timer = setTimeout(() => {
        setHighlightedLeaveId(null);
        onClearNotificationFocus?.();
      }, FOCUS_HIGHLIGHT_DURATION_MS);

      return () => clearTimeout(timer);
    }
    return undefined;
  }, [leaveRequests, leaveRequestsLoading, notificationFocus, onClearNotificationFocus]);

  useEffect(() => {
    if (!highlightedLeaveId || typeof window === "undefined") {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      const node = leaveRefs.current[highlightedLeaveId];
      if (node && typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: getScrollBehavior(node), block: "center" });
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [highlightedLeaveId, leaveRequests]);

  const openLeaveFormForDate = useCallback(
    (dateKey: string, slot: LeaveDurationSlot, targetClassId?: string | null) => {
      setStartDate(dateKey);
      setEndDate(dateKey);
      setIsMultiDay(false);
      setStartDateDirty(true);
      setEndDateDirty(true);
      setDurationSlot(slot);
      if (targetClassId && enrolledClasses.some((cls) => cls.id === targetClassId)) {
        setSelectedClassId(targetClassId);
      } else if (!selectedClassId && enrolledClasses[0]?.id) {
        setSelectedClassId(enrolledClasses[0].id);
      }
      setLeaveFormOpen(true);
      if (typeof window !== "undefined") {
        window.requestAnimationFrame(() => {
          const node = leaveFormRef.current;
          if (!node) return;
          if (typeof node.scrollIntoView === "function") {
            node.scrollIntoView({ behavior: getScrollBehavior(node), block: "nearest" });
          }
          const focusTarget = node.querySelector<HTMLElement>(
            'textarea, input:not([type="hidden"]):not([disabled])',
          );
          if (focusTarget && typeof focusTarget.focus === "function") {
            focusTarget.focus({ preventScroll: true });
          }
        });
      }
    },
    [enrolledClasses, selectedClassId],
  );

  // 消费来自伴学手账总览或命令面板的直达请求（例如点击「补办请假」）
  useEffect(() => {
    if (!requestedSection) return;
    if (lastConsumedSectionNonceRef.current === requestedSection.nonce) return;
    lastConsumedSectionNonceRef.current = requestedSection.nonce;
    if (requestedSection.openLeaveDialog) {
      openLeaveFormForDate(todayDateKey, "full_day");
    }
    onClearRequestedSection?.();
  }, [onClearRequestedSection, openLeaveFormForDate, requestedSection, todayDateKey]);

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
      const effectiveEndDate = isMultiDay && endDate >= startDate ? endDate : startDate;
      const res = await createParentLeaveRequestApi(activeChild.studentId, {
        classId: targetClassId,
        leaveType,
        durationSlot,
        startDate,
        endDate: effectiveEndDate,
        reason: reason.trim(),
      });
      onLeaveRequestsChanged?.([res.leaveRequest, ...leaveRequests]);
      setReason("");
      setStartDate(todayDateKey);
      setEndDate(todayDateKey);
      setIsMultiDay(false);
      setStartDateDirty(false);
      setEndDateDirty(false);
      setLeaveFormOpen(false);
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
      {/* 顶部纸眉与原位发起请假入口 */}
      <Paper stock="paper" rules="none" seed="parent-timetable-header" className="p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 font-hand text-2xl font-bold text-ink">
              <CalendarDays className="size-5 text-ink-you" />
              <span>{activeChild.displayName} 的五日周课表与请假</span>
            </h2>
            <p className="text-sm text-ink-muted">
              周课表自动标注临时调代课与停课印章；点击星期表头或课程格即可在下方原位展开请假条，对照课表填写不遮挡
            </p>
          </div>
          <Button
            type="button"
            variant={leaveFormOpen ? "outline" : "default"}
            className="print:hidden"
            data-testid="parent-toggle-inline-leave-btn"
            aria-expanded={leaveFormOpen}
            onClick={() => {
              if (leaveFormOpen) {
                setLeaveFormOpen(false);
              } else {
                openLeaveFormForDate(todayDateKey, "full_day");
              }
            }}
          >
            {leaveFormOpen ? (
              <>
                <ChevronUp className="size-4" />
                <span>收起请假条</span>
              </>
            ) : (
              <>
                <ClipboardPlus className="size-4" />
                <span>发起请假申请</span>
              </>
            )}
          </Button>
        </div>
      </Paper>

      {/* 主工作区原位可折叠请假表单（不遮挡下方五日周课表） */}
      {leaveFormOpen ? (
        <div ref={leaveFormRef} className="print:hidden">
          <Paper
            stock="paper"
            rules="none"
            seed={`parent-inline-leave-form-${activeChild.studentId}`}
            data-testid="parent-inline-leave-form"
            className="space-y-4 p-5 sm:p-6"
          >
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line-soft pb-3">
              <div className="space-y-0.5">
                <h3 className="font-hand text-lg font-bold text-ink">
                  为 {activeChild.displayName} 填写请假条
                </h3>
                <p className="text-xs text-ink-muted">
                  递交后班主任将在教师端收到提醒，审批结果实时同步至您的伴学手账
                </p>
              </div>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                aria-label="收起请假条"
                onClick={() => setLeaveFormOpen(false)}
              >
                <X className="size-4" />
              </Button>
            </div>

            <form onSubmit={(e) => void handleCreateLeave(e)} className="space-y-4">
              {enrolledClasses.length > 1 ? (
                <div className="space-y-1.5 sm:max-w-xs">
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

              <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                <div className="space-y-1.5 md:col-span-4">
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

                <div className="space-y-1.5 md:col-span-4">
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

                <div className="space-y-1.5 md:col-span-4">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="leave-start-date">
                      {isMultiDay ? "开始日期" : "请假日期"}
                    </Label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-ink-soft">
                      <Checkbox
                        checked={isMultiDay}
                        data-testid="leave-multiday-toggle"
                        onCheckedChange={(checked) => {
                          const next = Boolean(checked);
                          setIsMultiDay(next);
                          if (!next) {
                            setEndDate(startDate);
                          }
                        }}
                      />
                      <span>跨天请假</span>
                    </label>
                  </div>
                  <div className={isMultiDay ? "grid grid-cols-2 gap-2" : undefined}>
                    <Input
                      id="leave-start-date"
                      type="date"
                      value={startDate}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setStartDate(nextVal);
                        setStartDateDirty(true);
                        if (!isMultiDay || endDate < nextVal) {
                          setEndDate(nextVal);
                        }
                      }}
                      required
                    />
                    {isMultiDay ? (
                      <Input
                        id="leave-end-date"
                        data-testid="leave-end-date-input"
                        aria-label="结束日期"
                        type="date"
                        min={startDate}
                        value={endDate}
                        onChange={(e) => {
                          setEndDate(e.target.value);
                          setEndDateDirty(true);
                        }}
                        required
                      />
                    ) : null}
                  </div>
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
                    contextHint={`为 ${activeChild.displayName} 申请${leaveType === "sick" ? "病假" : "事假"}（${startDate}${isMultiDay && endDate !== startDate ? ` 至 ${endDate}` : ""}）`}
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
                      key={chip.label}
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-testid={`leave-reason-chip-${idx}`}
                      data-chip-leave-type={chip.leaveType}
                      onClick={() => {
                        setLeaveType(chip.leaveType);
                        setReason((prev) => applyLeaveReasonChip(prev, chip.label));
                      }}
                      className="h-auto rounded-full border border-line-soft bg-paper-shade/60 px-2.5 py-1 text-xs font-normal text-ink-soft transition-colors hover:border-ink-you/60 hover:bg-paper hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {chip.label}
                    </Button>
                  ))}
                </div>
                <Textarea
                  id="leave-reason-input"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="点击上方常用事由将自动联动病假/事假并填入，也可补充具体说明。"
                  rows={2}
                  required
                />
              </div>

              {isSandbox ? (
                <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
                  <Lock className="size-3.5 shrink-0" />
                  <span>只读沙盒模式下提交请假申请将被安全拦截。</span>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setLeaveFormOpen(false)}
                >
                  取消
                </Button>
                <Button type="submit" size="sm" disabled={submittingLeave} data-testid="leave-submit-btn">
                  <span>{submittingLeave ? "递交中..." : "递交请假条"}</span>
                </Button>
              </div>
            </form>
          </Paper>
        </div>
      ) : null}

      {/* 五日素纸周课表（支持点击表头/课程单元格原位展开请假条） */}
      <Paper
        stock="paper"
        rules="none"
        seed={`parent-graph-timetable-${activeChild.studentId}`}
        className="space-y-4 p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <h3 className="font-hand text-xl font-bold text-ink">周一至周五周课表</h3>
            <p className="text-xs text-ink-muted print:hidden">
              轻点星期表头可申请当天全天请假，轻点上午/下午课程格可预填对应时段
            </p>
          </div>
          <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end">
            {timetable.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-9 print:hidden sm:min-h-0"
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
            <div
              role="tablist"
              aria-label="课表视图切换"
              data-testid="parent-timetable-view-toggle"
              className="inline-flex items-center rounded-lg border border-line-soft bg-paper-shade/70 p-0.5 sm:hidden print:hidden"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mobileViewMode === "day"}
                data-testid="parent-timetable-mode-day"
                onClick={() => setMobileViewMode("day")}
                className={`min-h-8 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  mobileViewMode === "day"
                    ? "bg-marker text-primary-foreground shadow-xs"
                    : "text-ink-soft hover:text-ink"
                }`}
              >
                日视图
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mobileViewMode === "week"}
                data-testid="parent-timetable-mode-week"
                onClick={() => setMobileViewMode("week")}
                className={`min-h-8 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  mobileViewMode === "week"
                    ? "bg-marker text-primary-foreground shadow-xs"
                    : "text-ink-soft hover:text-ink"
                }`}
              >
                周视图
              </button>
            </div>
            <div className="hidden sm:inline-flex">
              <Stamp
                text={isEn ? "WEEKLY" : "周课表"}
                shape="rect"
                ink="ink-you"
                w={84}
                h={28}
                tilt={-2}
                seed="parent-tt-stamp"
              />
            </div>
          </div>
        </div>

        {/* 移动端默认激活的今日聚焦单日视图（< sm） */}
        <div
          data-testid="parent-timetable-day-view"
          data-selected-day={selectedDay}
          className={mobileViewMode === "day" ? "space-y-3.5 sm:hidden print:hidden" : "hidden"}
        >
          <div
            role="tablist"
            aria-label="星期切换"
            data-testid="parent-timetable-day-switcher"
            className="grid grid-cols-5 gap-1.5"
          >
            {WEEKDAYS.map((day) => {
              const dateKey = weekDateKeys[day.key];
              const isToday = day.key === todayDay;
              const isSelected = day.key === selectedDay;
              return (
                <button
                  key={day.key}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  data-testid={`parent-timetable-day-tab-${day.key}`}
                  data-date-key={dateKey}
                  data-is-today={isToday ? "true" : "false"}
                  onClick={() => {
                    setSelectedDay(day.key);
                    setSelectedDayDirty(true);
                  }}
                  className={`min-h-11 flex flex-col items-center justify-center rounded-lg px-1 py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isSelected
                      ? "bg-marker text-primary-foreground shadow-xs"
                      : "border border-line-soft bg-paper text-ink-soft hover:bg-paper-shade/60 hover:text-ink"
                  }`}
                >
                  <span className="text-xs font-semibold leading-tight">{day.label}</span>
                  <span
                    className={`ll-num mt-0.5 text-xs leading-tight tabular-nums ${
                      isSelected ? "opacity-90" : "text-ink-muted"
                    }`}
                  >
                    {dateKey.slice(5)}
                  </span>
                  {isToday ? (
                    <span
                      className={`mt-0.5 rounded-full px-1.5 py-px text-xs font-medium leading-none ${
                        isSelected
                          ? "bg-paper/20 text-primary-foreground"
                          : "bg-paper-shade text-ink"
                      }`}
                    >
                      今日
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {selectedDaySlots.length === 0 ? (
            <div
              data-testid="parent-timetable-day-empty"
              className="flex flex-col items-center justify-center gap-2 rounded-lg border border-line-soft bg-paper-shade/30 px-4 py-6 text-center text-xs text-ink-muted"
            >
              <p>
                {selectedDayMeta.label}（{weekDateKeys[selectedDay].slice(5)}）暂无安排课程
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-10"
                onClick={() => openLeaveFormForDate(weekDateKeys[selectedDay], "full_day")}
              >
                为 {selectedDayMeta.label} 申请全天请假
              </Button>
            </div>
          ) : (
            <div className="space-y-2.5" data-testid="parent-timetable-day-list">
              {selectedDaySlots.map((slot) => {
                const dateKey = weekDateKeys[selectedDay];
                const inferredDuration = resolveTimetableSlotLeaveDuration(slot.startTime);
                const durationLabel = inferredDuration === "afternoon" ? "下午" : "上午";
                const subjectLabel = formatTimetableSubject(slot.subject, locale);
                const periodLabel = formatTimetablePeriod(slot.periodLabel, locale);
                const teacherLabel = resolveSlotTeacherName(slot);
                const roomLabel = resolveSlotRoomLabel(slot, true);
                return (
                  <Button
                    key={slot.id}
                    type="button"
                    variant="ghost"
                    data-testid={`timetable-day-slot-${selectedDay}-${slot.id}`}
                    data-leave-date={dateKey}
                    data-leave-slot={inferredDuration}
                    aria-label={`针对 ${selectedDayMeta.label} ${subjectLabel}（${durationLabel}）发起请假`}
                    onClick={() =>
                      openLeaveFormForDate(dateKey, inferredDuration, slot.classId)
                    }
                    className="block h-auto w-full rounded-sm p-0 text-left font-normal whitespace-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Paper
                      stock="slip"
                      seed={`p-tt-day-${slot.id}`}
                      className="flex min-h-[76px] items-center gap-3.5 p-3 transition-colors hover:border-ink-you/60"
                    >
                      <div className="flex w-[88px] shrink-0 flex-col justify-center border-r border-line-soft pr-3">
                        <span className="font-hand text-sm font-bold text-ink">
                          {periodLabel}
                        </span>
                        <span className="ll-num mt-0.5 text-xs tabular-nums text-ink-muted">
                          {slot.startTime}-{slot.endTime}
                        </span>
                      </div>
                      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
                        <div className="flex items-start justify-between gap-1.5">
                          <span className="font-hand text-base font-bold leading-snug text-ink">
                            {subjectLabel}
                          </span>
                          {slot.overrideType ? (
                            <Badge
                              disableInk
                              variant="outline"
                              size="sm"
                              data-testid={`parent-timetable-day-override-badge-${slot.id}`}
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
                                  ? "border-red/45 bg-sticky-pink/45 text-red"
                                  : "border-hi-deep/45 bg-sticky-yellow/45 text-ink"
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
                          ) : null}
                        </div>
                        <span className="truncate text-xs leading-snug text-ink-soft">
                          {teacherLabel}
                        </span>
                        <span className="truncate text-xs leading-snug text-ink-muted">
                          {roomLabel}
                        </span>
                      </div>
                    </Paper>
                  </Button>
                );
              })}
            </div>
          )}
        </div>

        <div className={mobileViewMode === "week" ? "block" : "hidden sm:block print:block"}>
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
                          onClick={() => openLeaveFormForDate(dateKey, "full_day")}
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
                {periodRows.map((periodRow) => (
                  <TableRow key={periodRow.key}>
                    <TableCell className="font-hand font-bold">{periodRow.label}</TableCell>
                    {WEEKDAYS.map((day) => {
                      const dateKey = weekDateKeys[day.key];
                      const slot = slotMap.get(`${day.key}-${periodRow.key}`);
                      if (!slot) {
                        return (
                          <TableCell key={day.key} className="text-xs text-ink-muted">
                            —
                          </TableCell>
                        );
                      }
                      const inferredDuration = resolveTimetableSlotLeaveDuration(slot.startTime);
                      const durationLabel = inferredDuration === "afternoon" ? "下午" : "上午";
                      const subjectLabel = formatTimetableSubject(slot.subject, locale);
                      const teacherLabel = resolveSlotTeacherName(slot);
                      const roomLabel = resolveSlotRoomLabel(slot);
                      return (
                        <TableCell key={day.key} className="min-w-32 align-top">
                          <Button
                            type="button"
                            variant="ghost"
                            data-testid={`timetable-slot-leave-${day.key}-${slot.id}`}
                            data-leave-date={dateKey}
                            data-leave-slot={inferredDuration}
                            aria-label={`针对 ${day.label} ${subjectLabel}（${durationLabel}）发起请假`}
                            title={`点击针对 ${day.label} ${durationLabel}（${subjectLabel}）发起请假`}
                            onClick={() =>
                              openLeaveFormForDate(dateKey, inferredDuration, slot.classId)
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
                                  {subjectLabel}
                                </span>
                                {slot.overrideType ? (
                                  <Badge
                                    disableInk
                                    variant="outline"
                                    size="sm"
                                    data-testid={`parent-timetable-override-badge-${slot.id}`}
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
                                        ? "border-red/45 bg-sticky-pink/45 text-red"
                                        : "border-hi-deep/45 bg-sticky-yellow/45 text-ink"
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
                                ) : null}
                              </div>
                              <p className="ll-num text-xs tabular-nums text-ink-muted">
                                {slot.startTime}-{slot.endTime}
                              </p>
                              <div className="flex flex-col gap-0.5 text-xs">
                                <span className="truncate text-ink-soft">{teacherLabel}</span>
                                <span className="truncate text-ink-muted">{roomLabel}</span>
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
        </div>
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
                      text={isEn ? meta.stampEn : meta.stampZh}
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
