import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BellRing,
  CalendarClock,
  CheckCircle2,
  Clock,
  Lock,
  MapPin,
  Plus,
  Printer,
  RefreshCw,
  Unlock,
  Users,
  Video,
  XCircle,
} from "lucide-react";
import type {
  ConferenceSlotPreviewResponse,
  ParentConferenceEvent,
  ParentConferenceEventType,
  SchoolClassSummary,
  TeacherConferenceDetailResponse,
  TeacherConferenceSlot,
} from "@shared/types";
import {
  cancelTeacherConferenceSlotApi,
  createTeacherConferenceEventApi,
  fetchTeacherConferenceDetailApi,
  listTeacherConferenceEventsApi,
  previewTeacherConferenceSlotsApi,
  remindUnbookedConferenceParentsApi,
  updateTeacherConferenceEventApi,
} from "@/api";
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
import { ScrollArea } from "@/components/ui/scroll-area";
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
  useWorkspaceRouteOptional,
  WorkspacePageView,
} from "@/features/shell/WorkspaceRouteContext";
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
import { useI18n } from "@/i18n/context";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";

export interface TeacherConferencePanelProps {
  classes: SchoolClassSummary[];
  selectedClassId: string;
}

const DURATION_OPTIONS: Array<10 | 15 | 20 | 30> = [10, 15, 20, 30];

function resolveDefaultEventDate(): string {
  const d = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function TeacherConferencePanel({
  classes,
  selectedClassId,
}: TeacherConferencePanelProps) {
  const { t } = useI18n();
  const { guardWrite } = useRoleSandboxWriteGuard("教师");

  const [events, setEvents] = useState<ParentConferenceEvent[]>([]);
  const [loading, setLoading] = useState(false);

  // 创建与拆档预览弹窗状态
  const [createOpen, setCreateOpen] = useState(false);
  const [formClassId, setFormClassId] = useState(selectedClassId || classes[0]?.id || "");
  const [formTitle, setFormTitle] = useState("");
  const [formType, setFormType] = useState<ParentConferenceEventType>("conference");
  const [formDate, setFormDate] = useState(resolveDefaultEventDate);
  const [formStartTime, setFormStartTime] = useState("14:00");
  const [formEndTime, setFormEndTime] = useState("16:00");
  const [formDuration, setFormDuration] = useState<10 | 15 | 20 | 30>(15);
  const [formCapacity, setFormCapacity] = useState(1);
  const [formLocation, setFormLocation] = useState("");
  const [formMeetingLink, setFormMeetingLink] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formRemindBefore, setFormRemindBefore] = useState(120);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState<ConferenceSlotPreviewResponse | null>(null);
  const [creating, setCreating] = useState(false);

  // 活动详情抽屉状态
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailData, setDetailData] = useState<TeacherConferenceDetailResponse | null>(null);
  const [detailTab, setDetailTab] = useState<"booked" | "unbooked" | "slots">("booked");
  const [reminding, setReminding] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);

  // 取消单个时段弹窗状态
  const [cancelSlotTarget, setCancelSlotTarget] = useState<TeacherConferenceSlot | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancellingSlot, setCancellingSlot] = useState(false);

  useEffect(() => {
    if (selectedClassId) {
      setFormClassId(selectedClassId);
    } else if (!formClassId && classes[0]?.id) {
      setFormClassId(classes[0].id);
    }
  }, [classes, formClassId, selectedClassId]);

  const loadEvents = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listTeacherConferenceEventsApi(selectedClassId || undefined);
      setEvents(res.events ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载家长会预约列表失败");
    } finally {
      setLoading(false);
    }
  }, [selectedClassId]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const workspaceRoute = useWorkspaceRouteOptional();
  const urlSubView = workspaceRoute?.urlSubView ?? null;

  const openDetail = useCallback(async (eventId: string) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailTab("booked");
    try {
      const res = await fetchTeacherConferenceDetailApi(eventId);
      setDetailData(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载活动详情失败");
      setDetailData(null);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (
      urlSubView?.subview === "conference-detail" &&
      urlSubView.entityId &&
      (!detailOpen || detailData?.event.id !== urlSubView.entityId)
    ) {
      void openDetail(urlSubView.entityId);
    }
  }, [detailData?.event.id, detailOpen, openDetail, urlSubView]);

  const refreshDetail = async (eventId: string) => {
    try {
      const res = await fetchTeacherConferenceDetailApi(eventId);
      setDetailData(res);
    } catch {
      // ignore
    }
  };

  const handlePreviewSlots = async () => {
    const targetClassId = formClassId || classes[0]?.id || "";
    if (!targetClassId) {
      toast.error("请先选择目标班级");
      return;
    }
    setPreviewLoading(true);
    try {
      const res = await previewTeacherConferenceSlotsApi({
        classId: targetClassId,
        eventDate: formDate,
        startTime: formStartTime,
        endTime: formEndTime,
        slotDurationMinutes: formDuration,
        slotCapacity: formCapacity,
      });
      setPreviewData(res);
      if (res.conflicts.length > 0) {
        toast.warning(`${t.conference.conflictWarning}（${res.conflicts.length} 节）`);
      } else {
        toast.success(`已拆分 ${res.slots.length} 个连续时段，与课表无冲突`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "拆档预览失败");
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleCreateEvent = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!guardWrite("发布家长会预约时段")) return;
    const targetClassId = formClassId || classes[0]?.id || "";
    if (!targetClassId) {
      toast.error("请先选择目标班级");
      return;
    }
    if (!formTitle.trim()) {
      toast.error("请填写活动主题");
      return;
    }
    setCreating(true);
    try {
      const res = await createTeacherConferenceEventApi({
        classId: targetClassId,
        title: formTitle.trim(),
        description: formDescription.trim(),
        eventType: formType,
        eventDate: formDate,
        startTime: formStartTime,
        endTime: formEndTime,
        slotDurationMinutes: formDuration,
        slotCapacity: formCapacity,
        location: formLocation.trim(),
        meetingLink: formMeetingLink.trim(),
        remindBeforeMinutes: formRemindBefore,
      });
      toast.success(
        res.conflicts.length > 0
          ? `已发布活动并通知家长（注意：存在 ${res.conflicts.length} 处授课冲突）`
          : "已发布家长会时段并向班级家长推送预约通知",
      );
      setCreateOpen(false);
      setFormTitle("");
      setFormDescription("");
      setPreviewData(null);
      await loadEvents();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发布预约活动失败");
    } finally {
      setCreating(false);
    }
  };

  const handleRemindUnbooked = async (eventId: string) => {
    if (!guardWrite("一键催约未预约家长")) return;
    setReminding(true);
    try {
      const res = await remindUnbookedConferenceParentsApi(eventId);
      if (res.remindedCount === 0) {
        toast.info("暂无需要催约的已绑定未预约家长");
      } else {
        toast.success(`已向 ${res.remindedCount} 位未预约家长发送站内催约提醒`);
      }
      await refreshDetail(eventId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发送催约提醒失败");
    } finally {
      setReminding(false);
    }
  };

  const handleToggleEventStatus = async (ev: ParentConferenceEvent) => {
    if (!guardWrite("调整家长会活动状态")) return;
    const nextStatus = ev.status === "open" ? "closed" : "open";
    setUpdatingStatus(true);
    try {
      await updateTeacherConferenceEventApi(ev.id, { status: nextStatus });
      toast.success(nextStatus === "closed" ? "已关闭预约入口" : "已重新开放预约");
      await Promise.all([loadEvents(), refreshDetail(ev.id)]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新活动状态失败");
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleConfirmCancelSlot = async () => {
    if (!detailData || !cancelSlotTarget) return;
    if (!guardWrite("取消单个预约时段")) return;
    setCancellingSlot(true);
    try {
      const res = await cancelTeacherConferenceSlotApi(
        detailData.event.id,
        cancelSlotTarget.id,
        cancelReason.trim(),
      );
      toast.success(
        res.affectedCount > 0
          ? `时段已取消，已自动通知 ${res.affectedCount} 位受影响家长改约`
          : "该时段已取消",
      );
      setCancelSlotTarget(null);
      setCancelReason("");
      await Promise.all([loadEvents(), refreshDetail(detailData.event.id)]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "取消时段失败");
    } finally {
      setCancellingSlot(false);
    }
  };

  const conflictTimeSet = useMemo(() => {
    const set = new Set<string>();
    for (const c of previewData?.conflicts ?? []) {
      set.add(`${c.startTime}-${c.endTime}`);
    }
    return set;
  }, [previewData]);

  return (
    <div className="space-y-4" data-testid="teacher-conference-panel">
      <Paper stock="paper" seed="teacher-conference-header" className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <CalendarClock className="size-5 text-ink-you" />
              <h3 className="font-hand text-xl font-bold text-ink">{t.conference.tabTitle}</h3>
            </div>
            <p className="text-xs text-ink-muted">
              按起止时间一键拆分 10–30 分钟连续面谈时段，自动检测教师授课冲突并支持未约家长一键催办。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadEvents()}
              disabled={loading}
            >
              <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>刷新</span>
            </Button>
            <Button
              type="button"
              size="sm"
              data-testid="teacher-conference-create-btn"
              onClick={() => {
                setPreviewData(null);
                setCreateOpen(true);
              }}
            >
              <Plus className="size-4" />
              <span>{t.conference.createBtn}</span>
            </Button>
          </div>
        </div>
      </Paper>

      {events.length === 0 ? (
        <Paper stock="index-card" seed="teacher-conference-empty" className="p-6">
          <Empty seed="conference-empty-doodle">
            <EmptyHeader>
              <EmptyMedia doodle="calendar" size={64} />
              <EmptyTitle>暂未发布家长会或答疑预约</EmptyTitle>
              <EmptyDescription>
                点击右上角「{t.conference.createBtn}」，1 分钟内拆分连续面谈时段并自动通知班级家长。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Paper>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {events.map((ev) => {
            const isOpen = ev.status === "open";
            return (
              <Paper
                key={ev.id}
                stock="slip"
                seed={`teacher-conf-${ev.id}`}
                className="flex flex-col justify-between gap-3 p-4"
                data-testid={`teacher-conference-card-${ev.id}`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className="text-xs">
                          {ev.eventType === "office_hours" ? "教师答疑" : "家长会"}
                        </Badge>
                        <Badge variant="secondary" className="text-xs">
                          {ev.className}
                        </Badge>
                      </div>
                      <h4 className="truncate font-hand text-lg font-bold text-ink">{ev.title}</h4>
                    </div>
                    <Stamp
                      text={isOpen ? t.conference.statusOpen : t.conference.statusClosed}
                      shape="rect"
                      ink={isOpen ? "ink-you" : "ink"}
                      w={76}
                      h={24}
                      tilt={-2}
                      seed={`conf-stamp-${ev.id}`}
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-soft">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="size-3.5 text-ink-muted" />
                      {ev.eventDate} {ev.startTime}–{ev.endTime}（每档 {ev.slotDurationMinutes} 分钟）
                    </span>
                    {ev.location ? (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="size-3.5 text-ink-muted" />
                        {ev.location}
                      </span>
                    ) : null}
                  </div>

                  {ev.description ? (
                    <p className="line-clamp-2 text-xs text-ink-muted">{ev.description}</p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3">
                  <div className="flex items-center gap-2 text-xs text-ink-soft">
                    <Users className="size-3.5 text-ink-muted" />
                    <span className="ll-num font-medium tabular-nums">
                      已约 {ev.bookedCount} / {ev.totalCapacity} 名额（{ev.openSlots} 档开放）
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid={`teacher-conference-detail-btn-${ev.id}`}
                    onClick={() => void openDetail(ev.id)}
                  >
                    查看花名册与管理
                  </Button>
                </div>
              </Paper>
            );
          })}
        </div>
      )}

      {/* 发布活动与一键拆档预览 Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="font-hand text-xl">发布家长会 / 教师答疑时段</DialogTitle>
            <DialogDescription>
              设置日期、起止时间与单档时长后，可先预览分档并自动核查您的课表授课时间冲突。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(e) => void handleCreateEvent(e)} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="conf-class">目标班级</Label>
                <Select value={formClassId} onValueChange={setFormClassId}>
                  <SelectTrigger id="conf-class">
                    <SelectValue placeholder="选择班级" />
                  </SelectTrigger>
                  <SelectContent>
                    {classes.map((cls) => (
                      <SelectItem key={cls.id} value={cls.id}>
                        {cls.className}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="conf-type">活动类型</Label>
                <Select
                  value={formType}
                  onValueChange={(v) => setFormType(v as ParentConferenceEventType)}
                >
                  <SelectTrigger id="conf-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="conference">家长会一对一面谈</SelectItem>
                    <SelectItem value="office_hours">任课教师答疑时段</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="conf-title">活动主题</Label>
              <Input
                id="conf-title"
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                placeholder="例如：期中阶段家长一对一面谈"
                required
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="conf-date">日期</Label>
                <Input
                  id="conf-date"
                  type="date"
                  value={formDate}
                  onChange={(e) => {
                    setFormDate(e.target.value);
                    setPreviewData(null);
                  }}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="conf-start">开始时间</Label>
                <Input
                  id="conf-start"
                  type="time"
                  value={formStartTime}
                  onChange={(e) => {
                    setFormStartTime(e.target.value);
                    setPreviewData(null);
                  }}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="conf-end">结束时间</Label>
                <Input
                  id="conf-end"
                  type="time"
                  value={formEndTime}
                  onChange={(e) => {
                    setFormEndTime(e.target.value);
                    setPreviewData(null);
                  }}
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="conf-duration">单档时长</Label>
                <Select
                  value={String(formDuration)}
                  onValueChange={(v) => {
                    setFormDuration(Number(v) as 10 | 15 | 20 | 30);
                    setPreviewData(null);
                  }}
                >
                  <SelectTrigger id="conf-duration">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DURATION_OPTIONS.map((d) => (
                      <SelectItem key={d} value={String(d)}>
                        {d} 分钟 / 档
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="conf-cap">每档容量（户）</Label>
                <Input
                  id="conf-cap"
                  type="number"
                  min={1}
                  max={20}
                  value={formCapacity}
                  onChange={(e) => setFormCapacity(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="conf-remind">会前自动提醒</Label>
                <Select
                  value={String(formRemindBefore)}
                  onValueChange={(v) => setFormRemindBefore(Number(v))}
                >
                  <SelectTrigger id="conf-remind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="30">提前 30 分钟</SelectItem>
                    <SelectItem value="60">提前 1 小时</SelectItem>
                    <SelectItem value="120">提前 2 小时</SelectItem>
                    <SelectItem value="1440">提前 1 天</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="conf-location">面谈地点（选填）</Label>
                <Input
                  id="conf-location"
                  value={formLocation}
                  onChange={(e) => setFormLocation(e.target.value)}
                  placeholder="例如：教学楼 301 办公室 / 线上腾讯会议"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="conf-link">线上会议链接（选填）</Label>
                <Input
                  id="conf-link"
                  value={formMeetingLink}
                  onChange={(e) => setFormMeetingLink(e.target.value)}
                  placeholder="https://..."
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="conf-desc">面谈说明（选填）</Label>
              <Textarea
                id="conf-desc"
                rows={2}
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value)}
                placeholder="例如：请家长提前准备孩子近期作业与关注问题，每人 15 分钟。"
              />
            </div>

            {/* 一键拆档预览与课表冲突预警区 */}
            <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">时段拆分预览与课表冲突核查</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handlePreviewSlots()}
                  disabled={previewLoading}
                >
                  {previewLoading ? "正在核查..." : t.conference.previewBtn}
                </Button>
              </div>

              {previewData ? (
                <div className="space-y-2.5 pt-1">
                  {previewData.conflicts.length > 0 ? (
                    <div
                      className="space-y-1 rounded-sm border border-red/40 bg-paper p-2.5 text-xs text-red"
                      data-testid="conference-conflict-banner"
                    >
                      <div className="flex items-center gap-1.5 font-medium">
                        <AlertTriangle className="size-4 shrink-0" />
                        <span>{t.conference.conflictWarning}</span>
                      </div>
                      <ul className="list-disc space-y-0.5 pl-5 text-ink-soft">
                        {previewData.conflicts.map((c, i) => (
                          <li key={`${c.conflictingSlotId ?? i}-${c.startTime}`}>
                            {c.dayOfWeek} {c.startTime}–{c.endTime} · {c.conflictingSubject || "授课"}（{c.message}）
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <p className="flex items-center gap-1.5 text-xs text-ink-you">
                      <CheckCircle2 className="size-3.5" />
                      <span>已生成 {previewData.slots.length} 个连续时段，与您的课表授课时间无重叠。</span>
                    </p>
                  )}

                  <div className="flex flex-wrap gap-1.5">
                    {previewData.slots.map((sl) => {
                      const hasConflict = Array.from(conflictTimeSet).some((range) => {
                        const [cStart, cEnd] = range.split("-");
                        return sl.startTime < cEnd && cStart < sl.endTime;
                      });
                      return (
                        <Badge
                          key={sl.slotIndex}
                          variant={hasConflict ? "destructive" : "secondary"}
                          className="ll-num text-xs tabular-nums"
                        >
                          {sl.startTime}–{sl.endTime}
                        </Badge>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-ink-muted">
                  点击「{t.conference.previewBtn}」即可预览拆出的所有时段并检查授课冲突。
                </p>
              )}
            </div>

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setCreateOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={creating} data-testid="teacher-conference-submit-btn">
                {creating ? "发布中..." : t.conference.publishBtn}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 活动详情主工作区二级视图：已约 / 未约花名册、单档取消、一键催约、打印面谈清单 */}
      <WorkspacePageView
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        subviewId="conference-detail"
        entityId={detailData?.event.id}
        testId="teacher-conference-detail-workspace"
        breadcrumbLabel={detailData?.event.title ?? "家长会预约花名册"}
        title={detailData?.event.title ?? "家长会预约花名册"}
        description={
          detailData
            ? `${detailData.event.className} · ${detailData.event.eventDate} ${detailData.event.startTime}–${detailData.event.endTime}`
            : "正在加载活动详情..."
        }
        icon={<CalendarClock className="size-5 text-ink-you" />}
      >
        <Paper
          stock="paper"
          seed="teacher-conference-detail-surface"
          className="flex min-h-[60vh] flex-1 flex-col gap-4 p-5 print:p-0 print:shadow-none"
        >

          {detailLoading || !detailData ? (
            <div className="py-10 text-center text-sm text-ink-muted">正在加载预约数据...</div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-4 print:h-auto print:overflow-visible">
              {/* 顶部操作栏 */}
              <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">
                    {t.conference.bookedTab} {detailData.bookedStudents.length}
                  </Badge>
                  <Badge variant="outline">
                    {t.conference.unbookedTab} {detailData.unbookedStudents.length}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={reminding || detailData.unbookedStudents.length === 0 || detailData.event.status !== "open"}
                    onClick={() => void handleRemindUnbooked(detailData.event.id)}
                    data-testid="teacher-conference-remind-btn"
                  >
                    <BellRing className="size-3.5" />
                    <span>{reminding ? "发送中..." : t.conference.remindUnbookedBtn}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => window.print()}
                  >
                    <Printer className="size-3.5" />
                    <span>{t.conference.printRosterBtn}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={updatingStatus}
                    onClick={() => void handleToggleEventStatus(detailData.event)}
                  >
                    {detailData.event.status === "open" ? (
                      <>
                        <Lock className="size-3.5" />
                        <span>关闭预约</span>
                      </>
                    ) : (
                      <>
                        <Unlock className="size-3.5" />
                        <span>重新开放</span>
                      </>
                    )}
                  </Button>
                </div>
              </div>

              {detailData.event.meetingLink ? (
                <div className="flex items-center gap-1.5 text-xs text-ink-soft">
                  <Video className="size-3.5 text-ink-muted" />
                  <span className="truncate">线上会议：{detailData.event.meetingLink}</span>
                </div>
              ) : null}

              <Tabs
                value={detailTab}
                onValueChange={(v) => setDetailTab(v as "booked" | "unbooked" | "slots")}
                className="flex min-h-0 flex-1 flex-col print:h-auto print:overflow-visible"
              >
                <TabsList className="w-fit print:hidden">
                  <TabsTrigger value="booked">
                    {t.conference.bookedTab} ({detailData.bookedStudents.length})
                  </TabsTrigger>
                  <TabsTrigger value="unbooked">
                    {t.conference.unbookedTab} ({detailData.unbookedStudents.length})
                  </TabsTrigger>
                  <TabsTrigger value="slots">
                    全部时段 ({detailData.slots.length})
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="booked" className="mt-3 min-h-0 flex-1 print:h-auto print:overflow-visible">
                  <ScrollArea className="h-full pr-2 print:h-auto print:overflow-visible">
                    {detailData.bookedStudents.length === 0 ? (
                      <p className="py-8 text-center text-sm text-ink-muted">暂未收到家长预约。</p>
                    ) : (
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>面谈时段</TableHead>
                            <TableHead>学生</TableHead>
                            <TableHead>家长</TableHead>
                            <TableHead>家长备注</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {detailData.bookedStudents.map((b) => (
                            <TableRow key={b.bookingId}>
                              <TableCell className="ll-num whitespace-nowrap text-xs font-medium tabular-nums">
                                {b.startTime}–{b.endTime}
                              </TableCell>
                              <TableCell className="font-medium">{b.studentName}</TableCell>
                              <TableCell>{b.parentName}</TableCell>
                              <TableCell className="max-w-md text-xs text-ink-soft">
                                {b.note || "—"}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    )}
                  </ScrollArea>
                </TabsContent>

                <TabsContent value="unbooked" className="mt-3 min-h-0 flex-1 print:h-auto print:overflow-visible">
                  <ScrollArea className="h-full pr-2 print:h-auto print:overflow-visible">
                    {detailData.unbookedStudents.length === 0 ? (
                      <p className="py-8 text-center text-sm text-ink-you">全班学生均已完成预约！</p>
                    ) : (
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>未预约学生</TableHead>
                            <TableHead>已绑定家长</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {detailData.unbookedStudents.map((u) => (
                            <TableRow key={u.studentId}>
                              <TableCell className="font-medium">{u.studentName}</TableCell>
                              <TableCell className="text-xs text-ink-soft">
                                {u.parentNames.length > 0 ? u.parentNames.join("、") : "暂未绑定家长账号"}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    )}
                  </ScrollArea>
                </TabsContent>

                <TabsContent value="slots" className="mt-3 min-h-0 flex-1 print:h-auto print:overflow-visible">
                  <ScrollArea className="h-full pr-2 print:h-auto print:overflow-visible">
                    <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
                      {detailData.slots.map((sl) => (
                        <div
                          key={sl.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper p-3"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className="ll-num font-hand text-sm font-bold tabular-nums text-ink">
                                {sl.startTime}–{sl.endTime}
                              </span>
                              <Badge
                                variant={sl.status === "cancelled" ? "destructive" : "secondary"}
                                className="text-xs"
                              >
                                {sl.status === "cancelled"
                                  ? t.conference.statusCancelled
                                  : `已约 ${sl.bookedCount}/${sl.capacity}`}
                              </Badge>
                            </div>
                            {sl.bookings.length > 0 ? (
                              <p className="text-xs text-ink-soft">
                                {sl.bookings.map((b) => `${b.studentName}（${b.parentName}）`).join("、")}
                              </p>
                            ) : sl.cancelReason ? (
                              <p className="text-xs text-red">取消说明：{sl.cancelReason}</p>
                            ) : (
                              <p className="text-xs text-ink-muted">空闲待预约</p>
                            )}
                          </div>

                          {sl.status === "open" ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 text-xs text-red print:hidden"
                              onClick={() => {
                                setCancelSlotTarget(sl);
                                setCancelReason("");
                              }}
                            >
                              <XCircle className="size-3.5" />
                              <span>取消此时段</span>
                            </Button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </ScrollArea>
                </TabsContent>
              </Tabs>
            </div>
          )}
        </Paper>
      </WorkspacePageView>

      {/* 取消单个时段确认 Dialog */}
      <Dialog
        open={Boolean(cancelSlotTarget)}
        onOpenChange={(open) => {
          if (!open) setCancelSlotTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-hand text-lg">
              确认取消 {cancelSlotTarget?.startTime}–{cancelSlotTarget?.endTime} 时段？
            </DialogTitle>
            <DialogDescription>
              若该时段已有家长预约，系统将自动释放并向受影响家长推送站内改约通知。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="cancel-slot-reason">取消原因（选填，将同步通知家长）</Label>
            <Input
              id="cancel-slot-reason"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="例如：临时教研会议调课"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setCancelSlotTarget(null)}>
              返回
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={cancellingSlot}
              onClick={() => void handleConfirmCancelSlot()}
            >
              {cancellingSlot ? "处理中..." : "确认取消时段"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
