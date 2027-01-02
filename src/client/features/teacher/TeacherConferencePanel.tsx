import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BellRing,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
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
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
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
  useWorkspaceUrlSubView,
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
import { useI18nNamespace } from "@/i18n/context";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";

export interface TeacherConferencePanelProps {
  classes: SchoolClassSummary[];
  selectedClassId: string;
}

const DURATION_OPTIONS: Array<10 | 15 | 20 | 30> = [10, 15, 20, 30];

const TIME_PRESETS = [
  { id: "morning", label: "上午 09:00–11:00", startTime: "09:00", endTime: "11:00" },
  { id: "afternoon", label: "下午 14:00–16:00", startTime: "14:00", endTime: "16:00" },
  { id: "after-school", label: "放学后 16:30–18:00", startTime: "16:30", endTime: "18:00" },
  { id: "evening", label: "晚间 19:00–20:30", startTime: "19:00", endTime: "20:30" },
] as const;

const REMIND_BEFORE_LABELS: Record<number, string> = {
  30: "提前 30 分钟",
  60: "提前 1 小时",
  120: "提前 2 小时",
  1440: "提前 1 天",
};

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
  const { t, tn } = useI18nNamespace("teacher");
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
  const [editingClass, setEditingClass] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState<ConferenceSlotPreviewResponse | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewSeqRef = useRef(0);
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
      toast.error(err instanceof Error ? err.message : tn("conf.loadFailed", "加载家长会预约列表失败"));
    } finally {
      setLoading(false);
    }
  }, [selectedClassId, tn]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const urlSubView = useWorkspaceUrlSubView();

  const openDetail = useCallback(async (eventId: string) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailTab("booked");
    try {
      const res = await fetchTeacherConferenceDetailApi(eventId);
      setDetailData(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("conf.detailLoadFailed", "加载活动详情失败"));
      setDetailData(null);
    } finally {
      setDetailLoading(false);
    }
  }, [tn]);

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

  const effectiveFormClassId = formClassId || classes[0]?.id || "";
  const effectiveFormClass = useMemo(
    () => classes.find((c) => c.id === effectiveFormClassId) ?? null,
    [classes, effectiveFormClassId],
  );

  const previewValidationError = useMemo(() => {
    if (!effectiveFormClassId) return "请先选择目标班级";
    if (!formDate || !formStartTime || !formEndTime) return "请完善日期与起止时间";
    if (formEndTime <= formStartTime) return "结束时间需晚于开始时间";
    return null;
  }, [effectiveFormClassId, formDate, formEndTime, formStartTime]);

  useEffect(() => {
    if (!createOpen) return;
    if (previewValidationError) {
      setPreviewLoading(false);
      setPreviewError(null);
      return;
    }

    const seq = ++previewSeqRef.current;
    const controller = new AbortController();
    setPreviewLoading(true);
    setPreviewError(null);

    const timer = setTimeout(() => {
      void previewTeacherConferenceSlotsApi(
        {
          classId: effectiveFormClassId,
          eventDate: formDate,
          startTime: formStartTime,
          endTime: formEndTime,
          slotDurationMinutes: formDuration,
          slotCapacity: formCapacity,
        },
        controller.signal,
      )
        .then((res) => {
          if (seq !== previewSeqRef.current || controller.signal.aborted) return;
          setPreviewData(res);
          setPreviewError(null);
        })
        .catch((err) => {
          if (seq !== previewSeqRef.current || controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === "AbortError") return;
          setPreviewError(err instanceof Error ? err.message : "拆档预览失败");
        })
        .finally(() => {
          if (seq === previewSeqRef.current && !controller.signal.aborted) {
            setPreviewLoading(false);
          }
        });
    }, 300);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    createOpen,
    effectiveFormClassId,
    formCapacity,
    formDate,
    formDuration,
    formEndTime,
    formStartTime,
    previewValidationError,
  ]);

  const handleCreateEvent = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!guardWrite("发布家长会预约时段")) return;
    if (previewValidationError) {
      toast.error(previewValidationError);
      return;
    }
    if (!formTitle.trim()) {
      toast.error("请填写活动主题");
      return;
    }
    setCreating(true);
    try {
      const res = await createTeacherConferenceEventApi({
        classId: effectiveFormClassId,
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
      setAdvancedOpen(false);
      setEditingClass(false);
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
              <h3 className="font-hand text-xl font-bold text-ink">
                {tn("conf.tabTitle", t.conference.tabTitle)}
              </h3>
            </div>
            <p className="text-xs text-ink-muted">
              {tn(
                "conf.subtitle",
                "按起止时间一键拆分 10–30 分钟连续面谈时段，自动检测教师授课冲突并支持未约家长一键催办。",
              )}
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
              <span>{tn("conf.refresh", "刷新")}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              data-testid="teacher-conference-create-btn"
              onClick={() => {
                if (selectedClassId) {
                  setFormClassId(selectedClassId);
                }
                setEditingClass(false);
                setAdvancedOpen(false);
                setPreviewError(null);
                setCreateOpen(true);
              }}
            >
              <Plus className="size-4" />
              <span>{tn("conf.createBtn", t.conference.createBtn)}</span>
            </Button>
          </div>
        </div>
      </Paper>

      {events.length === 0 ? (
        <Paper stock="index-card" rules="none" seed="teacher-conference-empty" className="p-6">
          <Empty seed="conference-empty-doodle">
            <EmptyHeader>
              <EmptyMedia doodle="calendar" size={64} />
              <EmptyTitle>{tn("conf.emptyTitle", "暂未发布家长会或答疑预约")}</EmptyTitle>
              <EmptyDescription>
                {tn("conf.emptyDesc", "点击右上角「{btn}」，1 分钟内拆分连续面谈时段并自动通知班级家长。", {
                  btn: tn("conf.createBtn", t.conference.createBtn),
                })}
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
                          {ev.eventType === "office_hours"
                            ? tn("conf.type.office_hours", "教师答疑")
                            : tn("conf.type.conference", "家长会")}
                        </Badge>
                        <Badge variant="secondary" className="text-xs">
                          {ev.className}
                        </Badge>
                      </div>
                      <h4 className="truncate font-hand text-lg font-bold text-ink">{ev.title}</h4>
                    </div>
                    <Stamp
                      text={
                        isOpen
                          ? tn("conf.statusOpen", t.conference.statusOpen)
                          : tn("conf.statusClosed", t.conference.statusClosed)
                      }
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
                      {ev.eventDate} {ev.startTime}–{ev.endTime}
                      {tn("conf.slotDuration", "（每档 {min} 分钟）", { min: ev.slotDurationMinutes })}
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
                      {tn("conf.bookedProgress", "已约 {booked} / {total} 名额（{open} 档开放）", {
                        booked: ev.bookedCount,
                        total: ev.totalCapacity,
                        open: ev.openSlots,
                      })}
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid={`teacher-conference-detail-btn-${ev.id}`}
                    onClick={() => void openDetail(ev.id)}
                  >
                    {tn("conf.viewDetail", "查看花名册与管理")}
                  </Button>
                </div>
              </Paper>
            );
          })}
        </div>
      )}

      {/* 渐进式发布活动与 300ms 自动防抖冲突预览 Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent
          data-testid="teacher-conference-create-dialog"
          data-layout-mode="workspace"
          className="flex max-h-[90vh] flex-col overflow-hidden sm:max-w-2xl"
        >
          <DialogHeader className="shrink-0">
            <DialogTitle className="font-hand text-xl">
              {tn("conf.createTitle", "发布家长会 / 教师答疑时段")}
            </DialogTitle>
            <DialogDescription>
              {tn(
                "conf.createDesc",
                "填写核心主题与日期时段，系统将自动拆分连续面谈档期并实时核查课表授课冲突。",
              )}
            </DialogDescription>
          </DialogHeader>

          <ScrollCueContainer
            direction="vertical"
            showScrollButtons={false}
            className="min-h-0 flex-1"
            viewportClassName="pr-0.5"
          >
            <form onSubmit={(e) => void handleCreateEvent(e)} className="space-y-4">
            {/* 班级上下文轻量继承标签（未选班级或按需切换时展开下拉） */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/40 px-3 py-2">
              {effectiveFormClass && !editingClass ? (
                <>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-ink-soft">
                    <span>{tn("conf.targetClass", "目标班级")}</span>
                    <Badge variant="secondary" data-testid="conference-inherited-class-badge">
                      {effectiveFormClass.className}
                    </Badge>
                  </div>
                  {classes.length > 1 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      data-testid="conference-switch-class-btn"
                      onClick={() => setEditingClass(true)}
                    >
                      {tn("conf.switchClass", "切换班级")}
                    </Button>
                  ) : null}
                </>
              ) : (
                <div className="flex w-full flex-wrap items-center gap-2">
                  <Label htmlFor="conf-class" className="shrink-0 text-xs">
                    {tn("conf.targetClass", "目标班级")}
                  </Label>
                  <div className="min-w-0 flex-1">
                    <Select
                      value={effectiveFormClassId}
                      onValueChange={(v) => {
                        setFormClassId(v);
                        setEditingClass(false);
                      }}
                    >
                      <SelectTrigger id="conf-class" data-testid="conference-class-select">
                        <SelectValue placeholder={tn("conf.selectClass", "选择班级")} />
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
                </div>
              )}
            </div>

            {/* 核心输入 1 & 2：活动主题 + 活动类型 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="conf-title">{tn("conf.eventTitle", "活动主题")}</Label>
                <Input
                  id="conf-title"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder={tn("conf.eventTitlePlaceholder", "例如：期中阶段家长一对一面谈")}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="conf-type">{tn("conf.eventType", "活动类型")}</Label>
                <Select
                  value={formType}
                  onValueChange={(v) => setFormType(v as ParentConferenceEventType)}
                >
                  <SelectTrigger id="conf-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="conference">
                      {tn("conf.eventTypeConference", "家长会一对一面谈")}
                    </SelectItem>
                    <SelectItem value="office_hours">
                      {tn("conf.eventTypeOfficeHours", "任课教师答疑时段")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* 核心输入 3：日期与时段预设（含常见时段快捷按钮与单档时长） */}
            <div className="space-y-3 rounded-sm border border-line-soft p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">
                  {tn("conf.dateAndTime", "日期与时段设置")}
                </span>
                <div className="flex flex-wrap items-center gap-1.5" data-testid="conference-time-presets">
                  {TIME_PRESETS.map((preset) => {
                    const isActive =
                      formStartTime === preset.startTime && formEndTime === preset.endTime;
                    return (
                      <Button
                        key={preset.id}
                        type="button"
                        size="sm"
                        variant={isActive ? "default" : "outline"}
                        className="h-7 px-2 text-xs"
                        data-testid={`conference-preset-${preset.id}`}
                        onClick={() => {
                          setFormStartTime(preset.startTime);
                          setFormEndTime(preset.endTime);
                        }}
                      >
                        {tn(`conf.preset.${preset.id}`, preset.label)}
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="conf-date">日期</Label>
                  <Input
                    id="conf-date"
                    type="date"
                    value={formDate}
                    onChange={(e) => setFormDate(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="conf-duration">单档时长</Label>
                  <Select
                    value={String(formDuration)}
                    onValueChange={(v) => setFormDuration(Number(v) as 10 | 15 | 20 | 30)}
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
                  <Label htmlFor="conf-start">开始时间</Label>
                  <Input
                    id="conf-start"
                    type="time"
                    value={formStartTime}
                    onChange={(e) => setFormStartTime(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="conf-end">结束时间</Label>
                  <Input
                    id="conf-end"
                    type="time"
                    value={formEndTime}
                    onChange={(e) => setFormEndTime(e.target.value)}
                    required
                  />
                </div>
              </div>
            </div>

            {/* 实时自动防抖拆档预览与课表冲突核查区 */}
            <div
              data-testid="conference-auto-preview-box"
              className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/50 p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">分档预览与课表冲突自动核查</span>
                {previewLoading ? (
                  <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
                    <RefreshCw className="size-3 animate-spin" />
                    <span>正在实时核查...</span>
                  </span>
                ) : null}
              </div>

              {previewValidationError ? (
                <p
                  data-testid="conference-preview-validation-error"
                  className="flex items-center gap-1.5 text-xs text-red"
                >
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span>{previewValidationError}</span>
                </p>
              ) : previewError ? (
                <p className="text-xs text-red">{previewError}</p>
              ) : previewData ? (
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
                  调整日期、起止时间或单档时长后将自动预览分档并核查授课冲突。
                </p>
              )}
            </div>

            {/* 可折叠「更多高级选项」：容量、会前提醒、地点、线上链接、面谈说明 */}
            <div className="rounded-sm border border-line-soft">
              <button
                type="button"
                data-testid="conference-advanced-toggle"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-ink hover:bg-paper-shade/40"
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span>更多高级选项</span>
                  {!advancedOpen ? (
                    <span className="font-normal text-ink-muted">
                      每档 {formCapacity} 户 · {REMIND_BEFORE_LABELS[formRemindBefore] ?? `提前 ${formRemindBefore} 分钟`}提醒
                      {formLocation.trim() ? ` · ${formLocation.trim()}` : ""}
                    </span>
                  ) : null}
                </span>
                {advancedOpen ? (
                  <ChevronUp className="size-4 shrink-0 text-ink-muted" />
                ) : (
                  <ChevronDown className="size-4 shrink-0 text-ink-muted" />
                )}
              </button>

              {advancedOpen ? (
                <div
                  data-testid="conference-advanced-fields"
                  className="space-y-3 border-t border-line-soft p-3.5"
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="conf-cap">每档容量（户）</Label>
                      <Input
                        id="conf-cap"
                        type="number"
                        min={1}
                        max={20}
                        value={formCapacity}
                        onChange={(e) =>
                          setFormCapacity(Math.max(1, Math.min(20, Number(e.target.value) || 1)))
                        }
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
                </div>
              ) : null}
            </div>

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setCreateOpen(false)}>
                取消
              </Button>
              <Button
                type="submit"
                disabled={creating || Boolean(previewValidationError)}
                data-testid="teacher-conference-submit-btn"
              >
                {creating ? "发布中..." : t.conference.publishBtn}
              </Button>
            </DialogFooter>
            </form>
          </ScrollCueContainer>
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
