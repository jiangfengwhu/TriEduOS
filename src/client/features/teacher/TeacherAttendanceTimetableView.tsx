import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CalendarCheck,
  CalendarDays,
  Check,
  CheckCheck,
  Clock,
  Plus,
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
} from "@/api";
import { InlineContextualAgentBar } from "@/features/agent/InlineContextualAgentBar";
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
}

const WEEKDAYS: Array<{ key: DayOfWeek; label: string }> = [
  { key: "Mon", label: "周一" },
  { key: "Tue", label: "周二" },
  { key: "Wed", label: "周三" },
  { key: "Thu", label: "周四" },
  { key: "Fri", label: "周五" },
];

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

export function TeacherAttendanceTimetableView({
  classes,
  selectedClassId,
  onSelectClassId,
  currentUserId,
  onNavigateTab,
  onRefreshWorkspace,
}: TeacherAttendanceTimetableViewProps) {
  const { guardWrite } = useSandboxWriteGuard();
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  const [slots, setSlots] = useState<TimetableSlot[]>([]);
  const [overrides, setOverrides] = useState<TimetableDateOverride[]>([]);
  const [attendanceDate, setAttendanceDate] = useState(() => formatDateOnly());
  const [attendanceData, setAttendanceData] = useState<ClassAttendanceResponse | null>(null);
  const [attendanceDraft, setAttendanceDraft] = useState<Record<string, AttendanceStatus>>({});
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
  const [savingAttendance, setSavingAttendance] = useState(false);

  // Timetable Edit Sheet
  const [slotSheetOpen, setSlotSheetOpen] = useState(false);
  const [slotDay, setSlotDay] = useState<DayOfWeek>("Mon");
  const [slotPeriod, setSlotPeriod] = useState("第1节");
  const [slotSubject, setSlotSubject] = useState(activeClass?.subject || "数学");
  const [slotRoom, setSlotRoom] = useState("教学楼 302");
  const [slotNote, setSlotNote] = useState("");

  // Override form in sheet
  const [overrideDate, setOverrideDate] = useState(() => formatDateOnly());
  const [overrideType, setOverrideType] = useState<TimetableOverrideType>("substitute");
  const [overrideReason, setOverrideReason] = useState("");

  // Leave review AlertDialog
  const [reviewAction, setReviewAction] = useState<{
    req: LeaveRequest;
    decision: "approved" | "rejected";
  } | null>(null);

  const loadAll = useCallback(async (classId: string, date: string) => {
    if (!classId) return;
    const [slotRes, ovRes, attRes, leaveRes] = await Promise.allSettled([
      listClassTimetable(classId),
      listClassTimetableOverrides(classId),
      fetchClassAttendance(classId, date),
      fetchClassLeaveRequests(classId),
    ]);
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

  useEffect(() => {
    if (activeClass?.id) {
      void loadAll(activeClass.id, attendanceDate);
    }
  }, [activeClass?.id, attendanceDate, loadAll]);

  const handleSaveSlot = async () => {
    if (!activeClass || !guardWrite("保存课表排课")) return;
    const periodSpec = PERIODS.find((p) => p.label === slotPeriod) ?? PERIODS[0];
    try {
      await createTimetableSlot(activeClass.id, {
        dayOfWeek: slotDay,
        periodLabel: slotPeriod,
        startTime: periodSpec.start,
        endTime: periodSpec.end,
        subject: slotSubject.trim() || "数学",
        room: slotRoom.trim() || "本班教室",
        note: slotNote.trim(),
      });
      toast.success(`已排入 ${slotDay} ${slotPeriod}《${slotSubject}》`);
      setSlotNote("");
      await loadAll(activeClass.id, attendanceDate);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存课表失败");
    }
  };

  const handleDeleteSlot = async (slotId: string) => {
    if (!activeClass || !guardWrite("删除课表节次")) return;
    try {
      await deleteTimetableSlot(slotId);
      setSlots((prev) => prev.filter((s) => s.id !== slotId));
      toast.success("已移除该课表节次");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  const handleCreateOverride = async () => {
    if (!activeClass || !guardWrite("登记调代课或停课")) return;
    const firstSlot = slots[0];
    if (!firstSlot) {
      toast.error("请先添加至少一节常规课表，再登记调代课");
      return;
    }
    try {
      await createTimetableOverride(activeClass.id, {
        baseSlotId: firstSlot.id,
        overrideDate,
        overrideType,
        periodLabel: firstSlot.periodLabel,
        startTime: firstSlot.startTime,
        endTime: firstSlot.endTime,
        subject: firstSlot.subject,
        room: firstSlot.room,
        reason: overrideReason.trim() || "教研活动临时调课",
      });
      toast.success("已登记调代课印章");
      setOverrideReason("");
      await loadAll(activeClass.id, attendanceDate);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "登记调课失败");
    }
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

  const handleReviewLeave = async () => {
    if (!reviewAction || !activeClass || !guardWrite("审批家长请假条")) return;
    try {
      await reviewClassLeaveRequestApi(activeClass.id, reviewAction.req.id, {
        decision: reviewAction.decision,
        reviewNote:
          reviewAction.decision === "approved" ? "已批准请假，注意休息与补看课堂笔记。" : "请联系班主任核实请假时段。",
      });
      toast.success(reviewAction.decision === "approved" ? "已批准请假申请" : "已驳回请假申请");
      setReviewAction(null);
      await loadAll(activeClass.id, attendanceDate);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "审批请假失败");
    }
  };

  const pendingLeaves = leaveRequests.filter((l) => l.status === "pending");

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

      <Tabs defaultValue="timetable" className="w-full">
        <TabsList className="w-full flex-wrap sm:w-auto">
          <TabsTrigger value="timetable" className="gap-1.5">
            <CalendarDays className="size-4" />
            <span>五日周课表方格纸</span>
          </TabsTrigger>
          <TabsTrigger value="attendance" className="gap-1.5">
            <CalendarCheck className="size-4" />
            <span>进班点名考勤</span>
          </TabsTrigger>
          <TabsTrigger value="leaves" className="gap-1.5">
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
                  点击右上角「排课与调代课」新增节次或加盖调代课/停课印章
                </p>
              </div>
              {overrides.length > 0 ? (
                <Badge variant="secondary">本周调代课记录 {overrides.length} 条</Badge>
              ) : null}
            </div>

            <div className="overflow-x-auto">
              <div className="grid min-w-[680px] grid-cols-6 gap-2">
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
                      const slot = slots.find(
                        (s) => s.dayOfWeek === d.key && s.periodLabel === p.label,
                      );
                      const ov = slot
                        ? overrides.find((o) => o.baseSlotId === slot.id)
                        : undefined;
                      return (
                        <div
                          key={`${d.key}-${p.label}`}
                          className="min-h-20 rounded-sm border border-line-soft bg-paper/85 p-2"
                        >
                          {slot ? (
                            <div className="flex h-full flex-col justify-between gap-1">
                              <div className="flex items-start justify-between gap-1">
                                <span className="font-hand text-sm font-bold text-ink">
                                  {slot.subject}
                                </span>
                                <button
                                  type="button"
                                  aria-label="删除节次"
                                  onClick={() => void handleDeleteSlot(slot.id)}
                                  className="text-ink-muted hover:text-red"
                                >
                                  <Trash2 className="size-3" />
                                </button>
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
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setSlotDay(d.key);
                                setSlotPeriod(p.label);
                                setSlotSheetOpen(true);
                              }}
                              className="flex size-full items-center justify-center text-xs text-ink-muted hover:text-ink"
                            >
                              + 排课
                            </button>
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
                      <span>{ov.overrideDate} · {ov.overrideType === "cancelled" ? "停课" : "调代课"}：{ov.reason}</span>
                      <button
                        type="button"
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

        {/* 家长请假审批队列 */}
        <TabsContent value="leaves" className="mt-4">
          <Paper stock="paper" rules="ruled" seed="leave-queue-paper" className="p-5">
            <h3 className="font-hand text-xl font-bold text-ink">家长请假审批队列</h3>
            <p className="mt-0.5 text-xs text-ink-muted">
              批准请假后将自动联动当日考勤状态为「请假」
            </p>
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
                {leaveRequests.map((req) => (
                  <IndexCard key={req.id} seed={`leave-${req.id}`} hole>
                    <IndexCardHeader className="pb-2">
                      <div className="flex items-start justify-between gap-2">
                        <IndexCardTitle className="font-hand text-base font-bold text-ink">
                          {req.studentName} · 请假条
                        </IndexCardTitle>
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
                          seed={`lv-st-${req.id}`}
                        />
                      </div>
                    </IndexCardHeader>
                    <IndexCardContent className="space-y-1 text-xs text-ink-soft">
                      <p>时段：{req.startDate} 至 {req.endDate}</p>
                      <p>事由：{req.reason}</p>
                    </IndexCardContent>
                    {req.status === "pending" ? (
                      <IndexCardFooter className="flex items-center justify-end gap-2 pt-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="text-red"
                          onClick={() => setReviewAction({ req, decision: "rejected" })}
                        >
                          <X className="size-3.5" />
                          <span>驳回</span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => setReviewAction({ req, decision: "approved" })}
                        >
                          <Check className="size-3.5" />
                          <span>批准请假</span>
                        </Button>
                      </IndexCardFooter>
                    ) : null}
                  </IndexCard>
                ))}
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

      {/* 排课与调代课编辑 Sheet */}
      <Sheet open={slotSheetOpen} onOpenChange={setSlotSheetOpen}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle>排课与调代课管理</SheetTitle>
            <SheetDescription>新增常规周课表节次，或为特定日期加盖调代课/停课印章。</SheetDescription>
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
                        <SelectItem key={d.key} value={d.key}>{d.label}</SelectItem>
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
                        <SelectItem key={p.label} value={p.label}>{p.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs">学科</Label>
                  <Input value={slotSubject} onChange={(e) => setSlotSubject(e.target.value)} className="mt-1" />
                </div>
                <div>
                  <Label className="text-xs">教室</Label>
                  <Input value={slotRoom} onChange={(e) => setSlotRoom(e.target.value)} className="mt-1" />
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
              <Button type="button" size="sm" variant="outline" className="w-full" onClick={() => void handleCreateOverride()}>
                登记调代课印章
              </Button>
            </Paper>
          </div>
        </SheetContent>
      </Sheet>

      {/* 请假审批确认 AlertDialog */}
      <AlertDialog open={Boolean(reviewAction)} onOpenChange={(open) => !open && setReviewAction(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {reviewAction?.decision === "approved" ? "确认批准该请假申请？" : "确认驳回该请假申请？"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              学生：{reviewAction?.req.studentName}（{reviewAction?.req.startDate} 至 {reviewAction?.req.endDate}）。审批结果将实时通知家长。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleReviewLeave()}>
              确认{reviewAction?.decision === "approved" ? "批准" : "驳回"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
