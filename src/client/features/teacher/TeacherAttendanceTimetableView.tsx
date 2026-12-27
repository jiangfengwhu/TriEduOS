import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarCheck,
  CalendarDays,
  Check,
  CheckCheck,
  Clock,
  Pencil,
  Plus,
  Repeat2,
  Trash2,
  X,
} from "lucide-react";
import type {
  AttendanceItem,
  ClassAttendanceResponse,
  DayOfWeek,
  LeaveRequest,
  SchoolClassSummary,
  TimetableDateOverride,
  TimetableOverrideType,
  TimetableSlot,
} from "@shared/types";

type AttendanceStatus = AttendanceItem["status"];
import {
  bulkMarkAttendance,
  createTimetableOverride,
  createTimetableSlot,
  deleteTimetableOverride,
  deleteTimetableSlot,
  fetchClassAttendance,
  fetchClassLeaveRequests,
  listClassTimetable,
  listClassTimetableOverrides,
  reviewClassLeaveRequestApi,
  updateTimetableSlot,
} from "@/api";
import { InlineContextualAgentBar } from "@/features/agent/InlineContextualAgentBar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ClassContextBar,
  formatDateOnly,
  handleTeacherAgentCardAction,
  shouldRefreshOnAgentActionUpdate,
  useSandboxWriteGuard,
  type TeacherTabId,
} from "./shared";

export interface TeacherAttendanceTimetableViewProps {
  classes: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  currentUserId?: string;
  onNavigateTab?: (tab: TeacherTabId) => void;
  onRefreshWorkspace?: () => void;
  initialAction?: "open-slot" | "view-leaves" | null;
  onClearInitialAction?: () => void;
}

const WEEKDAYS: Array<{ key: DayOfWeek; label: string }> = [
  { key: "Mon", label: "周一" },
  { key: "Tue", label: "周二" },
  { key: "Wed", label: "周三" },
  { key: "Thu", label: "周四" },
  { key: "Fri", label: "周五" },
];

const WEEKDAY_LABEL_MAP: Record<DayOfWeek, string> = {
  Mon: "周一",
  Tue: "周二",
  Wed: "周三",
  Thu: "周四",
  Fri: "周五",
  Sat: "周六",
  Sun: "周日",
};

const PERIODS = [
  { label: "第1节", start: "08:00", end: "08:45" },
  { label: "第2节", start: "08:55", end: "09:40" },
  { label: "第3节", start: "10:00", end: "10:45" },
  { label: "第4节", start: "10:55", end: "11:40" },
  { label: "第5节", start: "14:00", end: "14:45" },
  { label: "第6节", start: "14:55", end: "15:40" },
];

const ATTENDANCE_STATUS_META: Record<
  AttendanceStatus,
  { label: string; stamp: string; ink: "green" | "ink-you" | "red" | "ink" }
> = {
  present: { label: "出勤", stamp: "全勤", ink: "green" },
  late: { label: "迟到", stamp: "迟到", ink: "ink-you" },
  excused: { label: "请假", stamp: "请假", ink: "ink" },
  absent: { label: "缺勤", stamp: "缺勤", ink: "red" },
};

const LEAVE_UNDO_WINDOW_MS = 5000;

export function resolveOverrideTargetSlot(
  slots: TimetableSlot[],
  targetSlotId?: string | null,
): TimetableSlot | null {
  if (!targetSlotId) return null;
  return slots.find((slot) => slot.id === targetSlotId) ?? null;
}

interface PendingLeaveBatch {
  classId: string;
  decision: "approved" | "rejected";
  items: LeaveRequest[];
  timer: ReturnType<typeof setTimeout>;
}

export function TeacherAttendanceTimetableView({
  classes,
  selectedClassId,
  onSelectClassId,
  currentUserId,
  onNavigateTab,
  onRefreshWorkspace,
  initialAction,
  onClearInitialAction,
}: TeacherAttendanceTimetableViewProps) {
  const { guardWrite } = useSandboxWriteGuard();
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  const [activeSubTab, setActiveSubTab] = useState<"timetable" | "attendance" | "leaves">(
    "timetable",
  );
  const [slots, setSlots] = useState<TimetableSlot[]>([]);
  const [overrides, setOverrides] = useState<TimetableDateOverride[]>([]);
  const [attendanceDate, setAttendanceDate] = useState(() => formatDateOnly());
  const [attendanceData, setAttendanceData] = useState<ClassAttendanceResponse | null>(null);
  const [attendanceDraft, setAttendanceDraft] = useState<Record<string, AttendanceStatus>>({});
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
  const [savingAttendance, setSavingAttendance] = useState(false);

  // Timetable Sheet (fallback / full form)
  const [slotSheetOpen, setSlotSheetOpen] = useState(false);
  const [slotDay, setSlotDay] = useState<DayOfWeek>("Mon");
  const [slotPeriod, setSlotPeriod] = useState("第1节");
  const [slotSubject, setSlotSubject] = useState(activeClass?.subject || "数学");
  const [slotRoom, setSlotRoom] = useState("教学楼 302");
  const [slotNote, setSlotNote] = useState("");

  // Explicit target slot for override (strictly bound to user selection)
  const [overrideTargetSlotId, setOverrideTargetSlotId] = useState("");
  const [overrideDate, setOverrideDate] = useState(() => formatDateOnly());
  const [overrideType, setOverrideType] = useState<TimetableOverrideType>("substitute");
  const [overrideSubject, setOverrideSubject] = useState("");
  const [overrideRoom, setOverrideRoom] = useState("");
  const [overrideReason, setOverrideReason] = useState("");

  // In-place cell Popover state (empty cell quick schedule)
  const [quickCellKey, setQuickCellKey] = useState<string | null>(null);
  const [quickSubject, setQuickSubject] = useState(activeClass?.subject || "数学");
  const [quickRoom, setQuickRoom] = useState("本班教室");
  const [quickNote, setQuickNote] = useState("");
  const [savingQuickSlot, setSavingQuickSlot] = useState(false);

  // In-place existing slot Popover state (edit or targeted override)
  const [activeSlotPopoverId, setActiveSlotPopoverId] = useState<string | null>(null);
  const [slotPopoverMode, setSlotPopoverMode] = useState<"edit" | "override">("edit");
  const [editSlotSubject, setEditSlotSubject] = useState("");
  const [editSlotRoom, setEditSlotRoom] = useState("");
  const [editSlotNote, setEditSlotNote] = useState("");
  const [savingSlotEdit, setSavingSlotEdit] = useState(false);

  // Leave approval batch selection & delayed-commit undo queue
  const [selectedLeaveIds, setSelectedLeaveIds] = useState<string[]>([]);
  const pendingLeaveBatchesRef = useRef<Map<string, PendingLeaveBatch>>(new Map());
  const mountedRef = useRef(true);

  const loadAll = useCallback(async (classId: string, date: string) => {
    if (!classId) return;
    const [slotRes, ovRes, attRes, leaveRes] = await Promise.allSettled([
      listClassTimetable(classId),
      listClassTimetableOverrides(classId),
      fetchClassAttendance(classId, date),
      fetchClassLeaveRequests(classId),
    ]);
    if (!mountedRef.current) return;
    if (slotRes.status === "fulfilled") setSlots(slotRes.value.slots ?? []);
    if (ovRes.status === "fulfilled") setOverrides(ovRes.value.overrides ?? []);
    if (attRes.status === "fulfilled") {
      setAttendanceData(attRes.value);
      const draft: Record<string, AttendanceStatus> = {};
      for (const rec of attRes.value.records ?? []) {
        draft[rec.studentId] = rec.status;
      }
      setAttendanceDraft(draft);
    }
    if (leaveRes.status === "fulfilled") setLeaveRequests(leaveRes.value.leaveRequests ?? []);
  }, []);

  const commitLeaveBatch = useCallback(
    async (batchKey: string) => {
      const batch = pendingLeaveBatchesRef.current.get(batchKey);
      if (!batch) return;
      clearTimeout(batch.timer);
      pendingLeaveBatchesRef.current.delete(batchKey);

      const reviewNote =
        batch.decision === "approved"
          ? "已批准请假，注意休息与补看课堂笔记。"
          : "请联系班主任核实请假时段。";

      const failedIds: string[] = [];
      for (const req of batch.items) {
        try {
          await reviewClassLeaveRequestApi(batch.classId, req.id, {
            decision: batch.decision,
            reviewNote,
          });
        } catch {
          failedIds.push(req.id);
        }
      }

      if (!mountedRef.current) return;

      if (failedIds.length > 0) {
        setLeaveRequests((prev) =>
          prev.map((item) =>
            failedIds.includes(item.id) ? { ...item, status: "pending" } : item,
          ),
        );
        toast.error(`有 ${failedIds.length} 条请假审批提交失败，已恢复为待审批状态`);
      } else if (activeClass?.id === batch.classId) {
        await loadAll(batch.classId, attendanceDate);
      }
    },
    [activeClass?.id, attendanceDate, loadAll],
  );

  const flushAllPendingLeaveBatches = useCallback(() => {
    const keys = Array.from(pendingLeaveBatchesRef.current.keys());
    for (const key of keys) {
      void commitLeaveBatch(key);
    }
  }, [commitLeaveBatch]);

  useEffect(() => {
    mountedRef.current = true;
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushAllPendingLeaveBatches();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      flushAllPendingLeaveBatches();
      mountedRef.current = false;
    };
  }, [flushAllPendingLeaveBatches]);

  // Flush pending leave commits and reset selection when class changes
  useEffect(() => {
    flushAllPendingLeaveBatches();
    setSelectedLeaveIds([]);
    setOverrideTargetSlotId("");
    setQuickCellKey(null);
    setActiveSlotPopoverId(null);
    if (activeClass?.subject) {
      setSlotSubject(activeClass.subject);
      setQuickSubject(activeClass.subject);
    }
  }, [activeClass?.id, activeClass?.subject, flushAllPendingLeaveBatches]);

  useEffect(() => {
    if (activeClass?.id) {
      void loadAll(activeClass.id, attendanceDate);
    }
  }, [activeClass?.id, attendanceDate, loadAll]);

  // Clear invalid overrideTargetSlotId if slots changed
  useEffect(() => {
    if (overrideTargetSlotId && !slots.some((s) => s.id === overrideTargetSlotId)) {
      setOverrideTargetSlotId("");
    }
  }, [overrideTargetSlotId, slots]);

  // Handle ⌘K deep action triggers
  useEffect(() => {
    if (!initialAction) return;
    if (initialAction === "open-slot") {
      setActiveSubTab("timetable");
      setSlotSheetOpen(true);
    } else if (initialAction === "view-leaves") {
      setActiveSubTab("leaves");
    }
    onClearInitialAction?.();
  }, [initialAction, onClearInitialAction]);

  const handleSaveSlot = async (overrideParams?: {
    dayOfWeek: DayOfWeek;
    periodLabel: string;
    subject: string;
    room: string;
    note: string;
  }) => {
    if (!activeClass || !guardWrite("保存课表排课")) return;
    const targetDay = overrideParams?.dayOfWeek ?? slotDay;
    const targetPeriod = overrideParams?.periodLabel ?? slotPeriod;
    const targetSubject = (overrideParams?.subject ?? slotSubject).trim() || "数学";
    const targetRoom = (overrideParams?.room ?? slotRoom).trim() || "本班教室";
    const targetNote = (overrideParams?.note ?? slotNote).trim();
    const periodSpec = PERIODS.find((p) => p.label === targetPeriod) ?? PERIODS[0];

    setSavingQuickSlot(true);
    try {
      await createTimetableSlot(activeClass.id, {
        dayOfWeek: targetDay,
        periodLabel: targetPeriod,
        startTime: periodSpec.start,
        endTime: periodSpec.end,
        subject: targetSubject,
        room: targetRoom,
        note: targetNote,
      });
      toast.success(`已排入 ${WEEKDAY_LABEL_MAP[targetDay]} ${targetPeriod}《${targetSubject}》`);
      setSlotNote("");
      setQuickNote("");
      setQuickCellKey(null);
      await loadAll(activeClass.id, attendanceDate);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存课表失败");
    } finally {
      setSavingQuickSlot(false);
    }
  };

  const handleUpdateSlot = async (slot: TimetableSlot) => {
    if (!activeClass || !guardWrite("编辑课表节次")) return;
    const nextSubject = editSlotSubject.trim();
    if (!nextSubject) {
      toast.error("请填写学科名称");
      return;
    }
    setSavingSlotEdit(true);
    try {
      await updateTimetableSlot(slot.id, {
        dayOfWeek: slot.dayOfWeek,
        periodLabel: slot.periodLabel,
        startTime: slot.startTime,
        endTime: slot.endTime,
        subject: nextSubject,
        room: editSlotRoom.trim() || "本班教室",
        note: editSlotNote.trim(),
      });
      toast.success(`已更新 ${WEEKDAY_LABEL_MAP[slot.dayOfWeek]} ${slot.periodLabel}《${nextSubject}》`);
      setActiveSlotPopoverId(null);
      await loadAll(activeClass.id, attendanceDate);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新课表节次失败");
    } finally {
      setSavingSlotEdit(false);
    }
  };

  const handleDeleteSlot = async (slotId: string) => {
    if (!activeClass || !guardWrite("删除课表节次")) return;
    try {
      await deleteTimetableSlot(slotId);
      setSlots((prev) => prev.filter((s) => s.id !== slotId));
      if (activeSlotPopoverId === slotId) setActiveSlotPopoverId(null);
      if (overrideTargetSlotId === slotId) setOverrideTargetSlotId("");
      toast.success("已移除该课表节次");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  const handleCreateOverride = async (explicitSlotId?: string) => {
    if (!activeClass || !guardWrite("登记调代课或停课")) return;
    const targetSlot = resolveOverrideTargetSlot(slots, explicitSlotId ?? overrideTargetSlotId);
    if (!targetSlot) {
      toast.error("请先点击课表节次或选择要调代课的目标节次");
      return;
    }
    try {
      await createTimetableOverride(activeClass.id, {
        baseSlotId: targetSlot.id,
        overrideDate,
        overrideType,
        periodLabel: targetSlot.periodLabel,
        startTime: targetSlot.startTime,
        endTime: targetSlot.endTime,
        subject: overrideSubject.trim() || targetSlot.subject,
        room: overrideRoom.trim() || targetSlot.room,
        reason: overrideReason.trim() || "教研活动临时调课",
      });
      toast.success(
        `已为 ${WEEKDAY_LABEL_MAP[targetSlot.dayOfWeek]} ${targetSlot.periodLabel}《${targetSlot.subject}》登记调代课`,
      );
      setOverrideReason("");
      setActiveSlotPopoverId(null);
      await loadAll(activeClass.id, attendanceDate);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "登记调课失败");
    }
  };

  const openExistingSlotPopover = (slot: TimetableSlot, mode: "edit" | "override" = "edit") => {
    setQuickCellKey(null);
    setActiveSlotPopoverId(slot.id);
    setSlotPopoverMode(mode);
    setEditSlotSubject(slot.subject);
    setEditSlotRoom(slot.room || "本班教室");
    setEditSlotNote(slot.note || "");
    setOverrideTargetSlotId(slot.id);
    setOverrideSubject(slot.subject);
    setOverrideRoom(slot.room || "本班教室");
    setOverrideReason("");
  };

  const handleMarkAllPresent = () => {
    const next: Record<string, AttendanceStatus> = {};
    for (const rec of attendanceData?.records ?? []) {
      next[rec.studentId] = "present";
    }
    setAttendanceDraft(next);
    toast.success("已一键预填全班出勤，点击「提交点名」生效");
  };

  const handleSubmitAttendance = async () => {
    if (!activeClass || !attendanceData || !guardWrite("提交课堂点名考勤")) return;
    const records = (attendanceData.records ?? []).map((rec) => ({
      studentUserId: rec.studentId,
      status: attendanceDraft[rec.studentId] ?? "present",
    }));
    if (records.length === 0) {
      toast.error("当前班级暂无学生可点名");
      return;
    }
    setSavingAttendance(true);
    try {
      await bulkMarkAttendance(activeClass.id, {
        recordDate: attendanceDate,
        records,
      });
      toast.success(`已完成 ${attendanceDate} 课堂点名（${records.length} 人）`);
      await loadAll(activeClass.id, attendanceDate);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交考勤失败");
    } finally {
      setSavingAttendance(false);
    }
  };

  const enqueueLeaveDecision = useCallback(
    (targets: LeaveRequest[], decision: "approved" | "rejected") => {
      if (!activeClass || !guardWrite("审批家长请假条")) return;
      const actionable = targets.filter((item) => item.status === "pending");
      if (actionable.length === 0) return;

      const targetIds = new Set(actionable.map((item) => item.id));
      setLeaveRequests((prev) =>
        prev.map((item) => (targetIds.has(item.id) ? { ...item, status: decision } : item)),
      );
      setSelectedLeaveIds((prev) => prev.filter((id) => !targetIds.has(id)));

      const batchKey = `${activeClass.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const timer = setTimeout(() => {
        void commitLeaveBatch(batchKey);
      }, LEAVE_UNDO_WINDOW_MS);

      pendingLeaveBatchesRef.current.set(batchKey, {
        classId: activeClass.id,
        decision,
        items: actionable,
        timer,
      });

      const actionLabel = decision === "approved" ? "已批准" : "已驳回";
      const summary =
        actionable.length === 1
          ? `${actionLabel}「${actionable[0].studentName}」的请假申请`
          : `${actionLabel} ${actionable.length} 条请假申请`;

      toast.success(summary, {
        duration: LEAVE_UNDO_WINDOW_MS,
        action: {
          label: "撤销",
          onClick: () => {
            const pending = pendingLeaveBatchesRef.current.get(batchKey);
            if (!pending) return;
            clearTimeout(pending.timer);
            pendingLeaveBatchesRef.current.delete(batchKey);
            const restoreIds = new Set(pending.items.map((item) => item.id));
            setLeaveRequests((prev) =>
              prev.map((item) => (restoreIds.has(item.id) ? { ...item, status: "pending" } : item)),
            );
            toast.info("已撤销请假审批，恢复待审批状态");
          },
        },
      });
    },
    [activeClass, commitLeaveBatch, guardWrite],
  );

  const pendingLeaves = useMemo(
    () => leaveRequests.filter((l) => l.status === "pending"),
    [leaveRequests],
  );

  const selectedPendingLeaves = useMemo(
    () => pendingLeaves.filter((l) => selectedLeaveIds.includes(l.id)),
    [pendingLeaves, selectedLeaveIds],
  );

  const allPendingSelected =
    pendingLeaves.length > 0 && selectedPendingLeaves.length === pendingLeaves.length;

  const toggleSelectAllPendingLeaves = (checked: boolean) => {
    if (checked) {
      setSelectedLeaveIds(pendingLeaves.map((l) => l.id));
    } else {
      setSelectedLeaveIds([]);
    }
  };

  const toggleLeaveSelection = (leaveId: string, checked: boolean) => {
    setSelectedLeaveIds((prev) =>
      checked ? (prev.includes(leaveId) ? prev : [...prev, leaveId]) : prev.filter((id) => id !== leaveId),
    );
  };

  const selectedSheetOverrideSlot = useMemo(
    () => resolveOverrideTargetSlot(slots, overrideTargetSlotId),
    [slots, overrideTargetSlotId],
  );

  return (
    <div className="flex flex-col gap-6">
      <ClassContextBar
        classes={classes}
        selectedClassId={selectedClassId}
        onSelectClassId={onSelectClassId}
        extra={
          <Button type="button" size="sm" onClick={() => setSlotSheetOpen(true)}>
            <Plus className="size-4" />
            <span>排课与调代课</span>
          </Button>
        }
      />

      <Tabs
        value={activeSubTab}
        onValueChange={(v) => setActiveSubTab(v as "timetable" | "attendance" | "leaves")}
        className="w-full"
      >
        <TabsList className="w-full flex-wrap sm:w-auto">
          <TabsTrigger value="timetable" className="gap-1.5" data-testid="timetable-tab-grid">
            <CalendarDays className="size-4" />
            <span>五日周课表方格纸</span>
          </TabsTrigger>
          <TabsTrigger value="attendance" className="gap-1.5" data-testid="timetable-tab-attendance">
            <CalendarCheck className="size-4" />
            <span>进班点名考勤</span>
          </TabsTrigger>
          <TabsTrigger value="leaves" className="gap-1.5" data-testid="timetable-tab-leaves">
            <Clock className="size-4" />
            <span>请假审批 ({pendingLeaves.length})</span>
          </TabsTrigger>
        </TabsList>

        {/* 五日周课表方格纸 */}
        <TabsContent value="timetable" className="mt-4 space-y-4">
          <Paper stock="graph" rules="graph" seed="timetable-graph-paper" className="p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-hand text-2xl font-bold text-ink">
                  {activeClass?.className ?? "班级"} · 五日周课表方格纸
                </h2>
                <p className="text-xs text-ink-muted">
                  点击空白格原位快排，点击已有节次可直接编辑或发起定向调代课
                </p>
              </div>
              {overrides.length > 0 ? (
                <Badge variant="secondary">本周调代课记录 {overrides.length} 条</Badge>
              ) : null}
            </div>

            <div className="overflow-x-auto">
              <div className="grid min-w-[680px] grid-cols-6 gap-2" data-testid="timetable-weekly-grid">
                <div className="p-2 text-center font-hand text-xs font-bold text-ink-muted">
                  节次 / 星期
                </div>
                {WEEKDAYS.map((d) => (
                  <div
                    key={d.key}
                    className="rounded-sm border border-line-soft bg-paper/80 p-2 text-center font-hand text-sm font-bold text-ink"
                  >
                    {d.label}
                  </div>
                ))}

                {PERIODS.map((p) => (
                  <div key={p.label} className="contents">
                    <div className="flex flex-col justify-center rounded-sm border border-line-soft bg-paper/70 p-2 text-center">
                      <span className="font-hand text-xs font-bold text-ink">{p.label}</span>
                      <span className="font-mono text-xs tabular-nums text-ink-muted">
                        {p.start}-{p.end}
                      </span>
                    </div>
                    {WEEKDAYS.map((d) => {
                      const cellKey = `${d.key}-${p.label}`;
                      const slot = slots.find(
                        (s) => s.dayOfWeek === d.key && s.periodLabel === p.label,
                      );
                      const ov = slot
                        ? overrides.find((o) => o.baseSlotId === slot.id)
                        : undefined;
                      return (
                        <div
                          key={cellKey}
                          className="min-h-20 rounded-sm border border-line-soft bg-paper/85 p-2"
                        >
                          {slot ? (
                            <Popover
                              open={activeSlotPopoverId === slot.id}
                              onOpenChange={(open) => {
                                if (open) {
                                  openExistingSlotPopover(slot, "edit");
                                } else if (activeSlotPopoverId === slot.id) {
                                  setActiveSlotPopoverId(null);
                                }
                              }}
                            >
                              <PopoverTrigger asChild>
                                <button
                                  type="button"
                                  data-testid={`timetable-slot-${slot.id}`}
                                  className="flex size-full flex-col justify-between gap-1 text-left transition-colors hover:bg-paper-shade/50 rounded-sm p-0.5"
                                >
                                  <div className="flex w-full items-start justify-between gap-1">
                                    <span className="font-hand text-sm font-bold text-ink">
                                      {slot.subject}
                                    </span>
                                    <Pencil className="size-3 shrink-0 text-ink-muted" />
                                  </div>
                                  <p className="text-xs text-ink-muted">
                                    {slot.room || "本班教室"}
                                  </p>
                                  {ov ? (
                                    <Stamp
                                      text={ov.overrideType === "cancelled" ? "停课" : "调代课"}
                                      shape="rect"
                                      ink="red"
                                      w={52}
                                      h={18}
                                      seed={`ov-${ov.id}`}
                                    />
                                  ) : null}
                                </button>
                              </PopoverTrigger>
                              <PopoverContent
                                collisionPadding={12}
                                className="w-72 space-y-3 p-3.5"
                                data-testid={`timetable-slot-popover-${slot.id}`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-hand text-sm font-bold text-ink">
                                    {d.label} {p.label}
                                  </span>
                                  <div className="flex items-center gap-1">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant={slotPopoverMode === "edit" ? "default" : "ghost"}
                                      className="h-7 px-2 text-xs"
                                      onClick={() => setSlotPopoverMode("edit")}
                                    >
                                      编辑
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant={slotPopoverMode === "override" ? "default" : "ghost"}
                                      className="h-7 px-2 text-xs"
                                      data-testid={`slot-mode-override-${slot.id}`}
                                      onClick={() => {
                                        setSlotPopoverMode("override");
                                        setOverrideTargetSlotId(slot.id);
                                        setOverrideSubject(slot.subject);
                                        setOverrideRoom(slot.room || "本班教室");
                                      }}
                                    >
                                      <Repeat2 className="size-3" />
                                      <span>调代课</span>
                                    </Button>
                                  </div>
                                </div>

                                {slotPopoverMode === "edit" ? (
                                  <div className="space-y-2.5">
                                    <div className="grid grid-cols-2 gap-2">
                                      <div>
                                        <Label className="text-xs">学科</Label>
                                        <Input
                                          value={editSlotSubject}
                                          onChange={(e) => setEditSlotSubject(e.target.value)}
                                          className="mt-1 h-8 text-xs"
                                        />
                                      </div>
                                      <div>
                                        <Label className="text-xs">教室</Label>
                                        <Input
                                          value={editSlotRoom}
                                          onChange={(e) => setEditSlotRoom(e.target.value)}
                                          className="mt-1 h-8 text-xs"
                                        />
                                      </div>
                                    </div>
                                    <Input
                                      value={editSlotNote}
                                      onChange={(e) => setEditSlotNote(e.target.value)}
                                      placeholder="备注（如：实验课 / 公开课）"
                                      className="h-8 text-xs"
                                    />
                                    <div className="flex items-center justify-between gap-2 pt-1">
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className="h-7 px-2 text-xs text-red"
                                        aria-label="删除节次"
                                        onClick={() => void handleDeleteSlot(slot.id)}
                                      >
                                        <Trash2 className="size-3.5" />
                                        <span>删除</span>
                                      </Button>
                                      <Button
                                        type="button"
                                        size="sm"
                                        className="h-7 px-3 text-xs"
                                        disabled={savingSlotEdit}
                                        onClick={() => void handleUpdateSlot(slot)}
                                      >
                                        {savingSlotEdit ? "保存中..." : "保存修改"}
                                      </Button>
                                    </div>
                                  </div>
                                ) : (
                                  <div className="space-y-2.5">
                                    <div className="rounded-sm border border-line-soft bg-paper-shade/50 px-2.5 py-1.5 text-xs text-ink-soft">
                                      绑定节次：{d.label} {slot.periodLabel} · {slot.subject}（{slot.room || "本班教室"}）
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                      <div>
                                        <Label className="text-xs">日期</Label>
                                        <Input
                                          type="date"
                                          value={overrideDate}
                                          onChange={(e) => setOverrideDate(e.target.value)}
                                          className="mt-1 h-8 text-xs"
                                        />
                                      </div>
                                      <div>
                                        <Label className="text-xs">类型</Label>
                                        <Select
                                          value={overrideType}
                                          onValueChange={(v) => setOverrideType(v as TimetableOverrideType)}
                                        >
                                          <SelectTrigger className="mt-1 h-8 text-xs">
                                            <SelectValue />
                                          </SelectTrigger>
                                          <SelectContent>
                                            <SelectItem value="substitute">代课</SelectItem>
                                            <SelectItem value="reschedule">调课</SelectItem>
                                            <SelectItem value="cancelled">停课</SelectItem>
                                          </SelectContent>
                                        </Select>
                                      </div>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                      <div>
                                        <Label className="text-xs">调整学科</Label>
                                        <Input
                                          value={overrideSubject}
                                          onChange={(e) => setOverrideSubject(e.target.value)}
                                          className="mt-1 h-8 text-xs"
                                        />
                                      </div>
                                      <div>
                                        <Label className="text-xs">调整教室</Label>
                                        <Input
                                          value={overrideRoom}
                                          onChange={(e) => setOverrideRoom(e.target.value)}
                                          className="mt-1 h-8 text-xs"
                                        />
                                      </div>
                                    </div>
                                    <Input
                                      value={overrideReason}
                                      onChange={(e) => setOverrideReason(e.target.value)}
                                      placeholder="原因说明（如：全区教研会）"
                                      className="h-8 text-xs"
                                    />
                                    <Button
                                      type="button"
                                      size="sm"
                                      className="h-8 w-full text-xs"
                                      data-testid={`confirm-targeted-override-${slot.id}`}
                                      onClick={() => void handleCreateOverride(slot.id)}
                                    >
                                      登记定向调代课
                                    </Button>
                                  </div>
                                )}
                              </PopoverContent>
                            </Popover>
                          ) : (
                            <Popover
                              open={quickCellKey === cellKey}
                              onOpenChange={(open) => {
                                if (open) {
                                  setActiveSlotPopoverId(null);
                                  setQuickCellKey(cellKey);
                                  setQuickSubject(activeClass?.subject || "数学");
                                  setQuickRoom("本班教室");
                                  setQuickNote("");
                                } else if (quickCellKey === cellKey) {
                                  setQuickCellKey(null);
                                }
                              }}
                            >
                              <PopoverTrigger asChild>
                                <button
                                  type="button"
                                  data-testid={`timetable-empty-${d.key}-${p.label}`}
                                  className="flex size-full items-center justify-center text-xs text-ink-muted hover:text-ink"
                                >
                                  + 原位排课
                                </button>
                              </PopoverTrigger>
                              <PopoverContent
                                collisionPadding={12}
                                className="w-64 space-y-2.5 p-3.5"
                                data-testid={`timetable-quick-popover-${d.key}-${p.label}`}
                              >
                                <div className="flex items-center justify-between">
                                  <span className="font-hand text-sm font-bold text-ink">
                                    原位快排 · {d.label} {p.label}
                                  </span>
                                  <span className="font-mono text-xs text-ink-muted">
                                    {p.start}-{p.end}
                                  </span>
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                  <div>
                                    <Label className="text-xs">学科</Label>
                                    <Input
                                      value={quickSubject}
                                      onChange={(e) => setQuickSubject(e.target.value)}
                                      className="mt-1 h-8 text-xs"
                                    />
                                  </div>
                                  <div>
                                    <Label className="text-xs">教室</Label>
                                    <Input
                                      value={quickRoom}
                                      onChange={(e) => setQuickRoom(e.target.value)}
                                      className="mt-1 h-8 text-xs"
                                    />
                                  </div>
                                </div>
                                <Input
                                  value={quickNote}
                                  onChange={(e) => setQuickNote(e.target.value)}
                                  placeholder="备注（选填）"
                                  className="h-8 text-xs"
                                />
                                <Button
                                  type="button"
                                  size="sm"
                                  className="h-8 w-full text-xs"
                                  disabled={savingQuickSlot}
                                  onClick={() =>
                                    void handleSaveSlot({
                                      dayOfWeek: d.key,
                                      periodLabel: p.label,
                                      subject: quickSubject,
                                      room: quickRoom,
                                      note: quickNote,
                                    })
                                  }
                                >
                                  {savingQuickSlot ? "保存中..." : "保存至该节次"}
                                </Button>
                              </PopoverContent>
                            </Popover>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            {overrides.length > 0 ? (
              <div className="mt-4 space-y-2 border-t border-line-soft pt-3">
                <p className="font-hand text-xs font-bold text-ink">近期调代课 / 停课批注</p>
                <div className="flex flex-wrap gap-2">
                  {overrides.map((ov) => (
                    <Badge key={ov.id} variant="outline" className="gap-1.5">
                      <span>
                        {ov.overrideDate} · {ov.periodLabel} {ov.subject} ·{" "}
                        {ov.overrideType === "cancelled" ? "停课" : "调代课"}：{ov.reason}
                      </span>
                      <button
                        type="button"
                        aria-label="撤销调课记录"
                        onClick={() => {
                          if (!guardWrite("撤销调课记录")) return;
                          void deleteTimetableOverride(ov.id).then(() => {
                            setOverrides((prev) => prev.filter((item) => item.id !== ov.id));
                            toast.success("已撤销调课记录");
                          });
                        }}
                      >
                        <X className="size-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              </div>
            ) : null}
          </Paper>
        </TabsContent>

        {/* 进班点名考勤区 */}
        <TabsContent value="attendance" className="mt-4">
          <Paper stock="paper" rules="ruled" seed="attendance-rollcall-paper" className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-hand text-xl font-bold text-ink">进班点名考勤台账</h3>
                <p className="text-xs text-ink-muted">一键全勤或逐位切换出勤/迟到/请假/缺勤印章</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="date"
                  value={attendanceDate}
                  onChange={(e) => setAttendanceDate(e.target.value)}
                  className="w-40"
                />
                <Button type="button" size="sm" variant="outline" onClick={handleMarkAllPresent}>
                  <CheckCheck className="size-4" />
                  <span>一键全勤</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={savingAttendance}
                  onClick={() => void handleSubmitAttendance()}
                >
                  {savingAttendance ? "提交中..." : "提交点名"}
                </Button>
              </div>
            </div>

            <Separator className="my-4" />

            {!attendanceData || (attendanceData.records ?? []).length === 0 ? (
              <Empty seed="attendance-empty">
                <EmptyHeader>
                  <EmptyTitle>暂无点名名单</EmptyTitle>
                  <EmptyDescription>请先在班级花名册中添加学生，再开启进班点名。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {attendanceData.records.map((rec) => {
                  const currentStatus = attendanceDraft[rec.studentId] ?? rec.status ?? "present";
                  const meta = ATTENDANCE_STATUS_META[currentStatus];
                  return (
                    <Paper
                      key={rec.studentId}
                      stock="slip"
                      edge="cut"
                      tilt={false}
                      seed={`att-${rec.studentId}`}
                      className="space-y-2.5 p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-hand text-base font-bold text-ink">
                          {rec.studentName}
                        </span>
                        <Stamp
                          text={meta.stamp}
                          shape="rect"
                          ink={meta.ink}
                          w={48}
                          h={22}
                          seed={`att-st-${rec.studentId}-${currentStatus}`}
                        />
                      </div>
                      <div className="grid grid-cols-4 gap-1">
                        {(["present", "late", "excused", "absent"] as AttendanceStatus[]).map(
                          (st) => (
                            <Button
                              key={st}
                              type="button"
                              size="sm"
                              variant={currentStatus === st ? "default" : "outline"}
                              className="h-7 px-1.5 text-xs"
                              onClick={() =>
                                setAttendanceDraft((prev) => ({
                                  ...prev,
                                  [rec.studentId]: st,
                                }))
                              }
                            >
                              {ATTENDANCE_STATUS_META[st].label}
                            </Button>
                          ),
                        )}
                      </div>
                    </Paper>
                  );
                })}
              </div>
            )}
          </Paper>
        </TabsContent>

        {/* 家长请假审批队列（单点生效 + 5 秒撤销窗口 + 批量一键审批） */}
        <TabsContent value="leaves" className="mt-4">
          <Paper stock="paper" rules="ruled" seed="leave-queue-paper" className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="font-hand text-xl font-bold text-ink">家长请假审批队列</h3>
                <p className="mt-0.5 text-xs text-ink-muted">
                  点击批准或驳回立即生效，5 秒内可在提示条点击「撤销」恢复待审状态；批准后自动联动当日考勤。
                </p>
              </div>
              {pendingLeaves.length > 0 ? (
                <div
                  className="flex flex-wrap items-center gap-2"
                  data-testid="leave-batch-toolbar"
                >
                  <label className="flex cursor-pointer items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-2.5 py-1.5 text-xs font-medium text-ink">
                    <Checkbox
                      checked={allPendingSelected}
                      aria-label="全选待审请假"
                      data-testid="leave-select-all-checkbox"
                      onCheckedChange={(checked) => toggleSelectAllPendingLeaves(checked === true)}
                    />
                    <span>全选待审 ({pendingLeaves.length})</span>
                  </label>
                  {selectedPendingLeaves.length > 0 ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="text-red"
                        data-testid="leave-batch-reject-btn"
                        onClick={() => enqueueLeaveDecision(selectedPendingLeaves, "rejected")}
                      >
                        <X className="size-3.5" />
                        <span>批量驳回 ({selectedPendingLeaves.length})</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        data-testid="leave-batch-approve-btn"
                        onClick={() => enqueueLeaveDecision(selectedPendingLeaves, "approved")}
                      >
                        <Check className="size-3.5" />
                        <span>批量批准 ({selectedPendingLeaves.length})</span>
                      </Button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
            <Separator className="my-4" />

            {leaveRequests.length === 0 ? (
              <Empty seed="leaves-empty">
                <EmptyHeader>
                  <EmptyTitle>当前暂无家长请假申请</EmptyTitle>
                  <EmptyDescription>家长端发起请假后，请假便签会实时出现在此队列中。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {leaveRequests.map((req) => {
                  const isPending = req.status === "pending";
                  const isSelected = selectedLeaveIds.includes(req.id);
                  return (
                    <IndexCard
                      key={req.id}
                      seed={`leave-${req.id}`}
                      hole
                      className={isSelected ? "ring-2 ring-ink-you/60" : ""}
                    >
                      <IndexCardHeader className="pb-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2">
                            {isPending ? (
                              <Checkbox
                                checked={isSelected}
                                aria-label={`勾选 ${req.studentName} 的请假申请`}
                                data-testid={`leave-checkbox-${req.id}`}
                                onCheckedChange={(checked) =>
                                  toggleLeaveSelection(req.id, checked === true)
                                }
                              />
                            ) : null}
                            <IndexCardTitle className="font-hand text-base font-bold text-ink">
                              {req.studentName} · 请假条
                            </IndexCardTitle>
                          </div>
                          <Stamp
                            text={
                              req.status === "approved"
                                ? "已批准"
                                : req.status === "rejected"
                                  ? "已驳回"
                                  : "待审批"
                            }
                            shape="rect"
                            ink={
                              req.status === "approved"
                                ? "green"
                                : req.status === "rejected"
                                  ? "red"
                                  : "ink-you"
                            }
                            w={60}
                            h={22}
                            seed={`lv-st-${req.id}-${req.status}`}
                          />
                        </div>
                      </IndexCardHeader>
                      <IndexCardContent className="space-y-1 text-xs text-ink-soft">
                        <p>
                          时段：{req.startDate} 至 {req.endDate}
                        </p>
                        <p>事由：{req.reason}</p>
                      </IndexCardContent>
                      {isPending ? (
                        <IndexCardFooter className="flex items-center justify-end gap-2 pt-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="text-red"
                            data-testid={`leave-reject-${req.id}`}
                            onClick={() => enqueueLeaveDecision([req], "rejected")}
                          >
                            <X className="size-3.5" />
                            <span>驳回</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            data-testid={`leave-approve-${req.id}`}
                            onClick={() => enqueueLeaveDecision([req], "approved")}
                          >
                            <Check className="size-3.5" />
                            <span>批准请假</span>
                          </Button>
                        </IndexCardFooter>
                      ) : null}
                    </IndexCard>
                  );
                })}
              </div>
            )}
          </Paper>
        </TabsContent>
      </Tabs>

      <InlineContextualAgentBar
        role="teacher"
        sectionLabel="课表与考勤"
        activeTab="timetable"
        classId={activeClass?.id ?? null}
        classNameLabel={activeClass?.className}
        userId={currentUserId || null}
        entities={
          activeClass
            ? [{ type: "class", id: activeClass.id, label: activeClass.className }]
            : []
        }
        contextSummary={`当前班级：${activeClass?.className ?? ""} · 常规课表 ${slots.length} 节 · 待审请假 ${pendingLeaves.length} 条`}
        quickPrompts={[
          "帮我起草一条因教研活动临时调课的班级群通知",
          "给连续请假两天的同学家长写一段温暖的课业补习建议",
        ]}
        onCardAction={(card, action) => handleTeacherAgentCardAction(card, action, onNavigateTab)}
        onActionUpdated={(action) => {
          if (shouldRefreshOnAgentActionUpdate(action)) {
            if (activeClass?.id) {
              void loadAll(activeClass.id, attendanceDate);
            }
            onRefreshWorkspace?.();
          }
        }}
      />

      {/* 排课与调代课编辑 Sheet（显式选择目标节次，禁止默认回退首节） */}
      <Sheet open={slotSheetOpen} onOpenChange={setSlotSheetOpen}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle>排课与调代课管理</SheetTitle>
            <SheetDescription>新增常规周课表节次，或为指定节次加盖调代课/停课印章。</SheetDescription>
          </SheetHeader>

          <div className="mt-5 space-y-5">
            <Paper stock="slip" seed="add-slot-form" className="space-y-3 p-4">
              <p className="font-hand text-sm font-bold text-ink">新增常规课表节次</p>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs">星期</Label>
                  <Select value={slotDay} onValueChange={(v) => setSlotDay(v as DayOfWeek)}>
                    <SelectTrigger className="mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {WEEKDAYS.map((d) => (
                        <SelectItem key={d.key} value={d.key}>
                          {d.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">节次</Label>
                  <Select value={slotPeriod} onValueChange={setSlotPeriod}>
                    <SelectTrigger className="mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PERIODS.map((p) => (
                        <SelectItem key={p.label} value={p.label}>
                          {p.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs">学科</Label>
                  <Input
                    value={slotSubject}
                    onChange={(e) => setSlotSubject(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">教室</Label>
                  <Input
                    value={slotRoom}
                    onChange={(e) => setSlotRoom(e.target.value)}
                    className="mt-1"
                  />
                </div>
              </div>
              <Input
                value={slotNote}
                onChange={(e) => setSlotNote(e.target.value)}
                placeholder="备注（如：实验课 / 公开课）"
              />
              <Button type="button" size="sm" className="w-full" onClick={() => void handleSaveSlot()}>
                保存课表节次
              </Button>
            </Paper>

            <Separator />

            <Paper stock="slip" seed="add-override-form" className="space-y-3 p-4">
              <p className="font-hand text-sm font-bold text-ink">临时调代课 / 停课登记</p>
              <div>
                <Label className="text-xs">目标节次（必选）</Label>
                <Select
                  value={overrideTargetSlotId}
                  onValueChange={(val) => {
                    setOverrideTargetSlotId(val);
                    const matched = slots.find((s) => s.id === val);
                    if (matched) {
                      setOverrideSubject(matched.subject);
                      setOverrideRoom(matched.room || "本班教室");
                    }
                  }}
                >
                  <SelectTrigger className="mt-1" data-testid="override-target-slot-select">
                    <SelectValue placeholder="请选择要调代课的课表节次..." />
                  </SelectTrigger>
                  <SelectContent>
                    {slots.length === 0 ? (
                      <SelectItem value="__none__" disabled>
                        暂无常规课表节次
                      </SelectItem>
                    ) : (
                      slots.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {WEEKDAY_LABEL_MAP[s.dayOfWeek]} {s.periodLabel} · {s.subject}（
                          {s.room || "本班教室"}）
                        </SelectItem>
                      ))
                    )}
                  </SelectContent>
                </Select>
                {selectedSheetOverrideSlot ? (
                  <p className="mt-1 text-xs text-ink-muted">
                    已绑定：{WEEKDAY_LABEL_MAP[selectedSheetOverrideSlot.dayOfWeek]}{" "}
                    {selectedSheetOverrideSlot.periodLabel}（{selectedSheetOverrideSlot.startTime}-
                    {selectedSheetOverrideSlot.endTime}）
                  </p>
                ) : null}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs">日期</Label>
                  <Input
                    type="date"
                    value={overrideDate}
                    onChange={(e) => setOverrideDate(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">类型</Label>
                  <Select
                    value={overrideType}
                    onValueChange={(v) => setOverrideType(v as TimetableOverrideType)}
                  >
                    <SelectTrigger className="mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="substitute">代课</SelectItem>
                      <SelectItem value="reschedule">调课</SelectItem>
                      <SelectItem value="cancelled">停课</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <Input
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="原因说明（如：全区教研会）"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="w-full"
                onClick={() => void handleCreateOverride()}
              >
                登记调代课印章
              </Button>
            </Paper>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
