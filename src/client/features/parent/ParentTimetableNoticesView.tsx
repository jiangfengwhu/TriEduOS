import { useEffect, useMemo, useState } from "react";
import {
  Bell,
  CalendarDays,
  CheckCircle2,
  ClipboardPlus,
  Lock,
  Pin,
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
  acknowledgeAnnouncement,
  cancelParentLeaveRequestApi,
  createParentLeaveRequestApi,
} from "@/api";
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { formatParentDate, useParentSandboxWriteGuard } from "./shared";

export interface ParentTimetableNoticesViewProps {
  activeChild: LinkedChildSummary;
  hub: ParentChildHubResponse | null;
  leaveRequests: LeaveRequest[];
  onLeaveRequestsChanged?: (items: LeaveRequest[]) => void;
  onRefreshChildHub?: () => void;
}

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
  onLeaveRequestsChanged,
  onRefreshChildHub,
}: ParentTimetableNoticesViewProps) {
  const { isSandbox, guardWrite } = useParentSandboxWriteGuard();
  const scopedHub = useMemo(
    () => scopeParentHubForChild(hub, activeChild.studentId),
    [activeChild.studentId, hub],
  );
  const todayDateKey = useMemo(
    () => resolveParentTodayDateKey(scopedHub?.todayDateKey),
    [scopedHub?.todayDateKey],
  );
  const todayDay = useMemo(() => getDayOfWeekFromDateKey(todayDateKey), [todayDateKey]);
  const weekDateKeys = useMemo(() => getWeekDateKeys(todayDateKey), [todayDateKey]);

  const [noticeFilter, setNoticeFilter] = useState<"all" | "unread" | "pinned">("all");
  const [ackedIds, setAckedIds] = useState<Record<string, boolean>>({});
  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false);
  const [leaveType, setLeaveType] = useState<LeaveType>("sick");
  const [durationSlot, setDurationSlot] = useState<LeaveDurationSlot>("full_day");
  const [startDate, setStartDate] = useState(() => todayDateKey);
  const [endDate, setEndDate] = useState(() => todayDateKey);
  const [startDateDirty, setStartDateDirty] = useState(false);
  const [endDateDirty, setEndDateDirty] = useState(false);
  const [reason, setReason] = useState("");
  const [submittingLeave, setSubmittingLeave] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<LeaveRequest | null>(null);

  // 切换子女时清空未提交请假弹窗、筛选与回执勾选状态，防止跨子女串台
  useEffect(() => {
    setNoticeFilter("all");
    setAckedIds({});
    setLeaveDialogOpen(false);
    setLeaveType("sick");
    setDurationSlot("full_day");
    setStartDateDirty(false);
    setEndDateDirty(false);
    setReason("");
    setCancelTarget(null);
  }, [activeChild.studentId]);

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

  const filteredAnnouncements = useMemo(() => {
    return announcements.filter((ann) => {
      const isAcked = Boolean(ann.acknowledgedByMe || ackedIds[ann.id]);
      if (noticeFilter === "unread") return !isAcked;
      if (noticeFilter === "pinned") return Boolean(ann.isPinned);
      return true;
    });
  }, [ackedIds, announcements, noticeFilter]);

  const handleAckAnnouncement = async (id: string) => {
    if (!guardWrite("确认班级通知已读回执")) return;
    try {
      await acknowledgeAnnouncement(id);
      setAckedIds((prev) => ({ ...prev, [id]: true }));
      toast.success("已提交通知已读回执");
      onRefreshChildHub?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交回执失败");
    }
  };

  const handleCreateLeave = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!reason.trim()) {
      toast.error("请简要填写请假事由");
      return;
    }
    if (!guardWrite("提交请假申请")) return;
    setSubmittingLeave(true);
    try {
      const res = await createParentLeaveRequestApi(activeChild.studentId, {
        classId: scopedHub?.enrolledClasses?.[0]?.id,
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

  const att = scopedHub?.attendanceSummary;
  const attendanceRate = Math.round((att?.rate ?? activeChild.attendanceRate ?? 1) * 100);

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
              方格纸课表自动标注临时调代课与停课印章；在线递交请假条并追踪班主任审批回执
            </p>
          </div>
          <Button type="button" onClick={() => setLeaveDialogOpen(true)}>
            <ClipboardPlus className="size-4" />
            <span>发起请假申请</span>
          </Button>
        </div>
      </Paper>

      {/* 五日方格纸周课表 */}
      <Paper
        stock="graph"
        rules="graph"
        seed={`parent-graph-timetable-${activeChild.studentId}`}
        className="space-y-4 p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-hand text-xl font-bold text-ink">周一至周五方格纸课表</h3>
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

        <div className="overflow-x-auto">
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
                      <div className="flex items-center gap-1.5">
                        <span>{day.label}</span>
                        <span className="text-xs font-normal text-ink-muted">
                          {dateKey.slice(5)}
                        </span>
                        {isToday ? (
                          <Badge variant="secondary" className="px-1.5 py-0 text-xs">
                            今日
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
                  <TableCell className="font-hand font-bold">{period}</TableCell>
                  {WEEKDAYS.map((day) => {
                    const slot = slotMap.get(`${day.key}-${period}`);
                    if (!slot) {
                      return (
                        <TableCell key={day.key} className="text-xs text-ink-muted">
                          —
                        </TableCell>
                      );
                    }
                    return (
                      <TableCell key={day.key} className="min-w-32 align-top">
                        <Paper stock="slip" seed={`p-tt-${slot.id}`} className="space-y-1 p-2.5">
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
                          <p className="text-xs text-ink-muted">
                            {slot.startTime}-{slot.endTime}
                          </p>
                          <p className="text-xs text-ink-soft">
                            {slot.overrideTeacherName || slot.teacherName || "任课老师"} ·{" "}
                            {slot.room || "本班"}
                          </p>
                        </Paper>
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </Paper>

      {/* 考勤统计 IndexCard + 请假审批进度卡片 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-5">
          <IndexCard seed="parent-att-summary-card" hole>
            <IndexCardHeader>
              <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                近期考勤统计卡
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="grid grid-cols-2 gap-3">
              <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-3">
                <p className="text-xs text-ink-muted">出勤率</p>
                <p className="font-hand text-2xl font-bold text-green">{attendanceRate}%</p>
              </div>
              <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-3">
                <p className="text-xs text-ink-muted">正常出勤</p>
                <p className="font-hand text-2xl font-bold text-ink">{att?.present ?? 0} 次</p>
              </div>
              <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-3">
                <p className="text-xs text-ink-muted">已请假</p>
                <p className="font-hand text-2xl font-bold text-ink-you">{att?.excused ?? 0} 次</p>
              </div>
              <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-3">
                <p className="text-xs text-ink-muted">迟到提醒</p>
                <p className="font-hand text-2xl font-bold text-ink">{att?.late ?? 0} 次</p>
              </div>
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">
              若孩子因病或家事需请假，可随时在线递交请假条，审批通过后自动同步考勤。
            </IndexCardFooter>
          </IndexCard>
        </div>

        <div className="lg:col-span-7">
          <Paper stock="paper" seed="parent-leave-list" className="space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-hand text-xl font-bold text-ink">请假审批进度</h3>
              <Badge variant="secondary">{leaveRequests.length} 条记录</Badge>
            </div>

            {leaveRequests.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>暂无请假记录</EmptyTitle>
                  <EmptyDescription>
                    孩子近期全勤表现平稳，如有事假或病假需求，点击右上角「发起请假申请」即可。
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="space-y-3">
                {leaveRequests.map((req) => {
                  const meta = LEAVE_STATUS_META[req.status] ?? LEAVE_STATUS_META.pending;
                  return (
                    <Paper
                      key={req.id}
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
                        <p className="text-xs text-ink-muted">
                          班主任批复：{req.reviewNote}
                        </p>
                      ) : null}

                      {req.status === "pending" ? (
                        <div className="flex justify-end pt-1">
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
                  );
                })}
              </div>
            )}
          </Paper>
        </div>
      </div>

      {/* 学校与班级通知列表（Tabs 筛选 + 一键确认已读回执） */}
      <Paper stock="paper" seed="parent-notices-sheet" className="space-y-4 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
            <Bell className="size-5 text-marker" />
            <span>学校与班级通知回执</span>
          </h3>

          <Tabs
            value={noticeFilter}
            onValueChange={(v) => setNoticeFilter(v as "all" | "unread" | "pinned")}
          >
            <TabsList>
              <TabsTrigger value="all">全部 ({announcements.length})</TabsTrigger>
              <TabsTrigger value="unread">
                待回执 (
                {announcements.filter((a) => !a.acknowledgedByMe && !ackedIds[a.id]).length})
              </TabsTrigger>
              <TabsTrigger value="pinned">
                置顶 ({announcements.filter((a) => a.isPinned).length})
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {filteredAnnouncements.length === 0 ? (
          <p className="py-4 text-center text-sm text-ink-muted">
            当前筛选条件下暂无班级通知，一切井然有序。
          </p>
        ) : (
          <div className="space-y-3">
            {filteredAnnouncements.map((ann) => {
              const isAcked = Boolean(ann.acknowledgedByMe || ackedIds[ann.id]);
              return (
                <Paper
                  key={ann.id}
                  stock="slip"
                  seed={`p-notice-${ann.id}`}
                  className="space-y-2 p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {ann.isPinned ? (
                          <Badge variant="default" className="gap-1">
                            <Pin className="size-3" />
                            <span>置顶</span>
                          </Badge>
                        ) : null}
                        <h4 className="font-hand text-base font-bold text-ink">{ann.titleZh}</h4>
                      </div>
                      <p className="text-sm leading-relaxed text-ink-soft">{ann.bodyZh}</p>
                      <p className="text-xs text-ink-muted">
                        发布时间：{formatParentDate(ann.publishedAt)}
                      </p>
                    </div>

                    <div className="shrink-0">
                      {isAcked ? (
                        <Badge variant="secondary" className="gap-1">
                          <CheckCircle2 className="size-3.5 text-green" />
                          <span>已确认回执</span>
                        </Badge>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => void handleAckAnnouncement(ann.id)}
                        >
                          <CheckCircle2 className="size-3.5" />
                          <span>确认已读回执</span>
                        </Button>
                      )}
                    </div>
                  </div>
                </Paper>
              );
            })}
          </div>
        )}
      </Paper>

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
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="leave-type-select">请假类型</Label>
                <Select value={leaveType} onValueChange={(v) => setLeaveType(v as LeaveType)}>
                  <SelectTrigger id="leave-type-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="sick">病假</SelectItem>
                    <SelectItem value="personal">事假</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="leave-slot-select">请假时段</Label>
                <Select
                  value={durationSlot}
                  onValueChange={(v) => setDurationSlot(v as LeaveDurationSlot)}
                >
                  <SelectTrigger id="leave-slot-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="full_day">全天</SelectItem>
                    <SelectItem value="morning">上午</SelectItem>
                    <SelectItem value="afternoon">下午</SelectItem>
                  </SelectContent>
                </Select>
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

            <div className="space-y-1.5">
              <Label htmlFor="leave-reason-input">请假事由</Label>
              <Textarea
                id="leave-reason-input"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="例如：昨晚轻微发烧，今日上午带孩子复诊，下午视情况返校。"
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
