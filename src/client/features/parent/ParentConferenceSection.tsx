import { useCallback, useEffect, useState } from "react";
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  MapPin,
  RefreshCw,
  Video,
  XCircle,
} from "lucide-react";
import type {
  ParentConferenceEventView,
  ParentConferenceSlotView,
} from "@shared/types";
import {
  bookParentConferenceSlotApi,
  cancelParentConferenceBookingApi,
  listParentConferencesForChildApi,
  rescheduleParentConferenceBookingApi,
} from "@/api";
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
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n/context";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";

export interface ParentConferenceSectionProps {
  studentId: string;
  studentName: string;
}

export function ParentConferenceSection({
  studentId,
  studentName,
}: ParentConferenceSectionProps) {
  const { t } = useI18n();
  const { guardWrite } = useRoleSandboxWriteGuard("家长");

  const [items, setItems] = useState<ParentConferenceEventView[]>([]);
  const [loading, setLoading] = useState(false);

  // 选档预约 / 改约弹窗状态
  const [dialogMode, setDialogMode] = useState<"book" | "reschedule" | null>(null);
  const [activeEventView, setActiveEventView] = useState<ParentConferenceEventView | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<ParentConferenceSlotView | null>(null);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // 取消预约确认弹窗
  const [cancelBookingId, setCancelBookingId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const loadConferences = useCallback(async () => {
    if (!studentId) return;
    setLoading(true);
    try {
      const res = await listParentConferencesForChildApi(studentId);
      setItems(res.conferences ?? []);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [studentId]);

  useEffect(() => {
    void loadConferences();
  }, [loadConferences]);

  const openBookDialog = (evView: ParentConferenceEventView, slot: ParentConferenceSlotView) => {
    setActiveEventView(evView);
    setSelectedSlot(slot);
    setNote(evView.myBooking?.note ?? "");
    setDialogMode(evView.myBooking ? "reschedule" : "book");
  };

  const handleConfirmBooking = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!activeEventView || !selectedSlot || !dialogMode) return;
    if (!guardWrite(dialogMode === "reschedule" ? "改约家长会时段" : "预约家长会时段")) return;

    setSubmitting(true);
    try {
      if (dialogMode === "book") {
        await bookParentConferenceSlotApi(activeEventView.event.id, {
          slotId: selectedSlot.id,
          studentId,
          note: note.trim(),
        });
        toast.success(`已为 ${studentName} 锁定 ${selectedSlot.startTime}–${selectedSlot.endTime} 面谈时段`);
      } else if (activeEventView.myBooking) {
        await rescheduleParentConferenceBookingApi(activeEventView.myBooking.id, {
          newSlotId: selectedSlot.id,
          note: note.trim(),
        });
        toast.success(`已改约至 ${selectedSlot.startTime}–${selectedSlot.endTime}，原时段已自动释放`);
      }
      setDialogMode(null);
      setSelectedSlot(null);
      await loadConferences();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败，请刷新后重试");
      // 发生 409 冲突时自动刷新最新余量，方便家长立即改选其他空档
      await loadConferences();
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmCancel = async () => {
    if (!cancelBookingId) return;
    if (!guardWrite("取消家长会预约")) return;
    setCancelling(true);
    try {
      await cancelParentConferenceBookingApi(cancelBookingId);
      toast.success("已取消本次面谈预约，名额已释放");
      setCancelBookingId(null);
      await loadConferences();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "取消预约失败");
    } finally {
      setCancelling(false);
    }
  };

  return (
    <Paper
      stock="paper"
      seed={`parent-conferences-${studentId}`}
      className="space-y-4 p-5 sm:p-6"
      data-testid="parent-conference-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
            <CalendarClock className="size-5 text-ink-you" />
            <span>家长会与教师答疑预约</span>
          </h3>
          <p className="text-xs text-ink-muted">
            轻点空闲时段即可为 {studentName} 锁定面谈名额；截止前可随时一键改约或取消
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => void loadConferences()}
          disabled={loading}
          className="print:hidden"
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>刷新余量</span>
        </Button>
      </div>

      {items.length === 0 ? (
        <Empty seed={`parent-conf-empty-${studentId}`}>
          <EmptyMedia doodle="calendar" size={64} />
          <EmptyHeader>
            <EmptyTitle>当前暂无开放预约的家长会或答疑</EmptyTitle>
            <EmptyDescription>
              老师发布面谈时段后，将第一时间在这里出现并同步推送提醒。
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="space-y-4">
          {items.map((item) => {
            const { event, slots, myBooking } = item;
            const isOpen = event.status === "open";
            return (
              <Paper
                key={event.id}
                stock="slip"
                seed={`parent-conf-card-${event.id}`}
                className="space-y-3 p-4"
                data-testid={`parent-conference-event-${event.id}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="text-xs">
                        {event.eventType === "office_hours" ? "教师答疑" : "家长会"}
                      </Badge>
                      <Badge variant="secondary" className="text-xs">
                        {event.className} · {event.teacherName}
                      </Badge>
                    </div>
                    <h4 className="font-hand text-lg font-bold text-ink">{event.title}</h4>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-soft">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-3.5 text-ink-muted" />
                        {event.eventDate} {event.startTime}–{event.endTime}
                      </span>
                      {event.location ? (
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="size-3.5 text-ink-muted" />
                          {event.location}
                        </span>
                      ) : null}
                      {event.meetingLink ? (
                        <a
                          href={event.meetingLink}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-ink-you underline underline-offset-2"
                        >
                          <Video className="size-3.5" />
                          <span>线上会议入口</span>
                        </a>
                      ) : null}
                    </div>
                  </div>

                  <Stamp
                    text={myBooking ? t.conference.statusBookedByMe : isOpen ? t.conference.statusOpen : t.conference.statusClosed}
                    shape="rect"
                    ink={myBooking ? "ink-you" : isOpen ? "marker" : "ink"}
                    w={76}
                    h={24}
                    tilt={-2}
                    seed={`pconf-stamp-${event.id}`}
                  />
                </div>

                {event.description ? (
                  <p className="text-xs text-ink-soft">{event.description}</p>
                ) : null}

                {/* 本人已约卡片 */}
                {myBooking ? (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-ink-you/40 bg-paper p-3"
                    data-testid={`parent-conference-my-booking-${event.id}`}
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-1.5 text-sm font-medium text-ink">
                        <CheckCircle2 className="size-4 text-ink-you" />
                        <span>
                          已为 {studentName} 预约：{myBooking.startTime}–{myBooking.endTime}
                        </span>
                      </div>
                      {myBooking.note ? (
                        <p className="text-xs text-ink-muted">我的备注：{myBooking.note}</p>
                      ) : null}
                    </div>
                    {myBooking.canModify ? (
                      <div className="flex items-center gap-2 print:hidden">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs text-red"
                          onClick={() => setCancelBookingId(myBooking.id)}
                          data-testid={`parent-conference-cancel-btn-${event.id}`}
                        >
                          <XCircle className="size-3.5" />
                          <span>{t.conference.cancelBookingBtn}</span>
                        </Button>
                      </div>
                    ) : (
                      <Badge variant="outline" className="text-xs">
                        已过改约截止时间
                      </Badge>
                    )}
                  </div>
                ) : null}

                {/* 时段网格（严格隐私隔离：仅展示时间、余量与可约状态） */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                  {slots.map((sl) => {
                    const isMine = sl.isBookedByMe;
                    const isAvailable = sl.availability === "available" && isOpen;
                    const canTap = isAvailable && (!myBooking || myBooking.canModify);
                    const statusText = isMine
                      ? t.conference.statusBookedByMe
                      : sl.availability === "cancelled"
                        ? t.conference.statusCancelled
                        : sl.availability === "full"
                          ? t.conference.statusFull
                          : sl.capacity > 1
                            ? `余 ${sl.remaining}/${sl.capacity}`
                            : "可约";

                    return (
                      <Button
                        key={sl.id}
                        type="button"
                        variant="ghost"
                        disabled={!canTap}
                        data-testid={`parent-conference-slot-${sl.id}`}
                        onClick={() => openBookDialog(item, sl)}
                        className={`h-auto flex-col items-start gap-0.5 rounded-sm border p-2.5 text-left font-normal transition-colors ${
                          isMine
                            ? "border-ink-you bg-paper-shade/80 text-ink"
                            : canTap
                              ? "border-line-soft bg-paper hover:border-ink-you hover:bg-paper-shade/50"
                              : "border-line-soft/60 bg-paper-shade/30 text-ink-muted opacity-70"
                        }`}
                      >
                        <span className="ll-num text-xs font-semibold tabular-nums">
                          {sl.startTime}–{sl.endTime}
                        </span>
                        <span className="text-xs text-ink-soft">
                          {myBooking && canTap ? `点击改约（${statusText}）` : statusText}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              </Paper>
            );
          })}
        </div>
      )}

      {/* 预约 / 原子改约确认 Dialog */}
      <Dialog
        open={Boolean(dialogMode && activeEventView && selectedSlot)}
        onOpenChange={(open) => {
          if (!open) {
            setDialogMode(null);
            setSelectedSlot(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-hand text-xl">
              {dialogMode === "reschedule" ? t.conference.rescheduleBtn : t.conference.bookBtn}
            </DialogTitle>
            <DialogDescription>
              {activeEventView?.event.title} · {activeEventView?.event.eventDate}{" "}
              {selectedSlot?.startTime}–{selectedSlot?.endTime}
              {dialogMode === "reschedule"
                ? "（改约在同一事务内完成，若新时段已被约满则原预约保持不变）"
                : ""}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(e) => void handleConfirmBooking(e)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="parent-conf-note">给老师的简短备注（选填，仅您与老师可见）</Label>
              <Textarea
                id="parent-conf-note"
                rows={3}
                maxLength={300}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="例如：希望重点了解孩子近期数学解题思路与居家配合建议。"
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setDialogMode(null);
                  setSelectedSlot(null);
                }}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={submitting}
                data-testid="parent-conference-confirm-btn"
              >
                {submitting
                  ? "提交中..."
                  : dialogMode === "reschedule"
                    ? "确认原子改约"
                    : "确认预约此时段"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 取消预约确认 AlertDialog */}
      <AlertDialog
        open={Boolean(cancelBookingId)}
        onOpenChange={(open) => {
          if (!open) setCancelBookingId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认取消本次面谈预约？</AlertDialogTitle>
            <AlertDialogDescription>
              取消后该时段名额将立即释放给其他家庭，如仍需面谈可随时重新选择其他空档。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>保留预约</AlertDialogCancel>
            <AlertDialogAction
              disabled={cancelling}
              onClick={() => void handleConfirmCancel()}
            >
              {cancelling ? "取消中..." : "确认取消"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Paper>
  );
}
