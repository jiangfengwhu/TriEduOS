import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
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
import { getScrollBehavior } from "@/lib/scroll-behavior";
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
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { Textarea } from "@/components/ui/textarea";
import { useI18nNamespace } from "@/core";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import { useLazyOverlayMount, useRetainedOverlayData } from "@/hooks/use-lazy-overlay-mount";

const LazyInAppWebPreviewDialog = lazy(() =>
  import("@/features/shared/InAppWebPreviewDialog").then((m) => ({
    default: m.InAppWebPreviewDialog,
  })),
);

export interface ParentConferenceSectionProps {
  studentId: string;
  studentName: string;
  highlightedEventId?: string | null;
  onOpenConferenceCountChange?: (count: number) => void;
}

interface PendingSlotSelection {
  eventId: string;
  slot: ParentConferenceSlotView;
  mode: "book" | "reschedule";
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String((err as { name?: unknown }).name ?? "") : "";
  return name === "AbortError";
}

export function ParentConferenceSection({
  studentId,
  studentName,
  highlightedEventId = null,
  onOpenConferenceCountChange,
}: ParentConferenceSectionProps) {
  const { t, tn } = useI18nNamespace("parent");
  const { guardWrite } = useRoleSandboxWriteGuard("家长");

  const [items, setItems] = useState<ParentConferenceEventView[]>([]);
  const [loading, setLoading] = useState(() => Boolean(studentId));
  const [loadError, setLoadError] = useState<string | null>(null);

  // 原位选档预约 / 改约状态（展开在当前场次时段网格下方）
  const [pendingSelection, setPendingSelection] = useState<PendingSlotSelection | null>(null);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // 取消预约确认弹窗
  const [cancelBookingId, setCancelBookingId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [activeMeeting, setActiveMeeting] = useState<{
    url: string;
    title: string;
    subtitle: string;
  } | null>(null);
  const retainedActiveMeeting = useRetainedOverlayData(activeMeeting);
  const activeMeetingMounted = useLazyOverlayMount(Boolean(activeMeeting));
  const eventRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const requestSeqRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeStudentIdRef = useRef<string>(studentId);
  activeStudentIdRef.current = studentId;

  // 多子女切换时立即中止旧请求、清空旧列表与交互态并进入显式加载态，防止跨子女串台与空态闪烁
  useEffect(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setItems([]);
    setLoadError(null);
    setLoading(Boolean(studentId));
    setPendingSelection(null);
    setNote("");
    setCancelBookingId(null);
    onOpenConferenceCountChange?.(0);
  }, [onOpenConferenceCountChange, studentId]);

  // 组件卸载时中止在途请求
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const loadConferences = useCallback(async () => {
    const targetStudentId = studentId;
    requestSeqRef.current += 1;
    const seq = requestSeqRef.current;

    abortControllerRef.current?.abort();
    if (!targetStudentId) {
      abortControllerRef.current = null;
      setItems([]);
      setLoadError(null);
      setLoading(false);
      onOpenConferenceCountChange?.(0);
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await listParentConferencesForChildApi(targetStudentId, controller.signal);
      if (
        controller.signal.aborted ||
        requestSeqRef.current !== seq ||
        activeStudentIdRef.current !== targetStudentId
      ) {
        return;
      }
      const nextItems = res.conferences ?? [];
      setItems(nextItems);
      setLoadError(null);
      onOpenConferenceCountChange?.(
        nextItems.filter((item) => item.event.status === "open").length,
      );
    } catch (err) {
      if (
        controller.signal.aborted ||
        isAbortError(err) ||
        requestSeqRef.current !== seq ||
        activeStudentIdRef.current !== targetStudentId
      ) {
        return;
      }
      setItems([]);
      setLoadError(
        err instanceof Error && err.message.trim()
          ? err.message
          : "加载家长会场次失败，请检查网络后重试",
      );
      onOpenConferenceCountChange?.(0);
    } finally {
      if (requestSeqRef.current === seq && activeStudentIdRef.current === targetStudentId) {
        setLoading(false);
      }
    }
  }, [onOpenConferenceCountChange, studentId]);

  useEffect(() => {
    void loadConferences();
  }, [loadConferences]);

  useEffect(() => {
    if (!highlightedEventId || typeof window === "undefined") return;
    const rafId = window.requestAnimationFrame(() => {
      const node = eventRefs.current[highlightedEventId];
      if (node && typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: getScrollBehavior(node), block: "center" });
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [highlightedEventId, items]);

  const handleSelectSlot = (evView: ParentConferenceEventView, slot: ParentConferenceSlotView) => {
    if (
      pendingSelection &&
      pendingSelection.eventId === evView.event.id &&
      pendingSelection.slot.id === slot.id
    ) {
      setPendingSelection(null);
      return;
    }
    const isSameEvent = pendingSelection?.eventId === evView.event.id;
    setPendingSelection({
      eventId: evView.event.id,
      slot,
      mode: evView.myBooking ? "reschedule" : "book",
    });
    if (!isSameEvent) {
      setNote(evView.myBooking?.note ?? "");
    }
  };

  const handleConfirmBooking = async (
    e: React.SyntheticEvent<HTMLFormElement>,
    evView: ParentConferenceEventView,
  ) => {
    e.preventDefault();
    if (!pendingSelection || pendingSelection.eventId !== evView.event.id) return;
    const { slot, mode } = pendingSelection;
    if (!guardWrite(mode === "reschedule" ? "改约家长会时段" : "预约家长会时段")) return;

    setSubmitting(true);
    try {
      if (mode === "book") {
        await bookParentConferenceSlotApi(evView.event.id, {
          slotId: slot.id,
          studentId,
          note: note.trim(),
        });
        toast.success(tn("conference.bookSuccess", "已为 {studentName} 锁定 {start}–{end} 面谈时段", { studentName, start: slot.startTime, end: slot.endTime }));
      } else if (evView.myBooking) {
        await rescheduleParentConferenceBookingApi(evView.myBooking.id, {
          newSlotId: slot.id,
          note: note.trim(),
        });
        toast.success(tn("conference.rescheduleSuccess", "已改约至 {start}–{end}，原时段已自动释放", { start: slot.startTime, end: slot.endTime }));
      }
      setPendingSelection(null);
      setNote("");
      await loadConferences();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("conference.actionFailed", "操作失败，请刷新后重试"));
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
      toast.success(tn("conference.cancelSuccess", "已取消本次面谈预约，名额已释放"));
      setCancelBookingId(null);
      await loadConferences();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("conference.cancelFailed", "取消预约失败"));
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
            <span>{tn("conference.title", "家长会与教师答疑预约")}</span>
          </h3>
          <p className="text-xs text-ink-muted">
            {tn("conference.subtitle", "轻点空闲时段即可为 {studentName} 锁定面谈名额；截止前可随时一键改约或取消", { studentName })}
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
          <span>{tn("conference.refreshSlots", "刷新余量")}</span>
        </Button>
      </div>

      {loading && items.length === 0 ? (
        <Paper
          stock="slip"
          seed={`parent-conf-loading-${studentId}`}
          data-testid="parent-conference-loading"
          role="status"
          aria-live="polite"
          className="flex flex-col items-center justify-center gap-2.5 p-8 text-center"
        >
          <RefreshCw className="size-5 animate-spin text-ink-you" aria-hidden="true" />
          <p className="text-sm font-medium text-ink">{tn("conference.loadingTitle", "正在加载 {studentName} 的家长会场次…", { studentName })}</p>
          <p className="text-xs text-ink-muted">{tn("conference.loadingDesc", "正在同步班级开放时段与最新余量，请稍候。")}</p>
        </Paper>
      ) : loadError ? (
        <Paper
          stock="slip"
          seed={`parent-conf-error-${studentId}`}
          data-testid="parent-conference-error"
          role="alert"
          className="flex flex-col items-center justify-center gap-3 border border-red/30 p-6 text-center"
        >
          <AlertCircle className="size-6 text-red" aria-hidden="true" />
          <div className="space-y-1">
            <p className="text-sm font-medium text-ink">{tn("conference.loadErrorTitle", "家长会场次加载失败")}</p>
            <p className="text-xs text-ink-soft">{loadError}</p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="parent-conference-retry-btn"
            onClick={() => void loadConferences()}
            disabled={loading}
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>{tn("conference.retry", "重新加载")}</span>
          </Button>
        </Paper>
      ) : items.length === 0 ? (
        <Empty seed={`parent-conf-empty-${studentId}`}>
          <EmptyMedia doodle="calendar" size={64} />
          <EmptyHeader>
            <EmptyTitle>{tn("conference.emptyTitle", "当前暂无开放预约的家长会或答疑")}</EmptyTitle>
            <EmptyDescription>
              {tn("conference.emptyDesc", "老师发布面谈时段后，将第一时间在这里出现并同步推送提醒。")}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="space-y-4">
          {items.map((item) => {
            const { event, slots, myBooking } = item;
            const isOpen = event.status === "open";
            const isHighlighted = highlightedEventId === event.id;
            const activeSelection =
              pendingSelection?.eventId === event.id ? pendingSelection : null;
            return (
              <div
                key={event.id}
                ref={(el) => {
                  eventRefs.current[event.id] = el;
                }}
                data-highlighted={isHighlighted ? "true" : undefined}
                className={
                  isHighlighted
                    ? "rounded-sm ring-2 ring-marker ring-offset-2 ring-offset-paper"
                    : undefined
                }
              >
              <Paper
                stock="slip"
                seed={`parent-conf-card-${event.id}`}
                className="space-y-3 p-4"
                data-testid={`parent-conference-event-${event.id}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="text-xs">
                        {event.eventType === "office_hours"
                          ? tn("conference.typeOfficeHours", "教师答疑")
                          : tn("conference.typeConference", "家长会")}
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
                        <button
                          type="button"
                          data-testid={`parent-conference-meeting-btn-${event.id}`}
                          className="inline-flex items-center gap-1 text-ink-you underline underline-offset-2 hover:text-ink"
                          onClick={() =>
                            setActiveMeeting({
                              url: event.meetingLink!,
                              title: `${event.title} · ${tn("conference.onlineMeeting", "线上会议")}`,
                              subtitle: `${event.className} · ${event.teacherName} · ${event.eventDate} ${event.startTime}–${event.endTime}`,
                            })
                          }
                        >
                          <Video className="size-3.5" />
                          <span>{tn("conference.joinOnlineMeeting", "站内进入线上会议")}</span>
                        </button>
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
                          {tn("conference.bookedForStudent", "已为 {studentName} 预约：{start}–{end}", {
                            studentName,
                            start: myBooking.startTime,
                            end: myBooking.endTime,
                          })}
                        </span>
                      </div>
                      {myBooking.note ? (
                        <p className="text-xs text-ink-muted">
                          {tn("conference.myNotePrefix", "我的备注：")}
                          {myBooking.note}
                        </p>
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
                        {tn("conference.pastCutoff", "已过改约截止时间")}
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
                    const isSelected = activeSelection?.slot.id === sl.id;
                    const statusText = isMine
                      ? t.conference.statusBookedByMe
                      : sl.availability === "cancelled"
                        ? t.conference.statusCancelled
                        : sl.availability === "full"
                          ? t.conference.statusFull
                          : sl.capacity > 1
                            ? tn("conference.remainingSeats", "余 {remaining}/{capacity}", { remaining: sl.remaining, capacity: sl.capacity })
                            : tn("conference.available", "可约");

                    return (
                      <Button
                        key={sl.id}
                        type="button"
                        variant="ghost"
                        disabled={!canTap}
                        aria-pressed={isSelected}
                        data-testid={`parent-conference-slot-${sl.id}`}
                        onClick={() => handleSelectSlot(item, sl)}
                        className={`h-auto flex-col items-start gap-0.5 rounded-sm border p-2.5 text-left font-normal transition-colors ${
                          isSelected
                            ? "border-ink-you bg-paper-shade/80 text-ink ring-2 ring-ink-you/60"
                            : isMine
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
                          {isSelected
                            ? tn("conference.selected", "已选中")
                            : myBooking && canTap
                              ? tn("conference.tapToReschedule", "点击改约（{status}）", { status: statusText })
                              : statusText}
                        </span>
                      </Button>
                    );
                  })}
                </div>

                {/* 原位预约 / 原子改约确认条（点击可约时段后展开在当前场次时段网格下方） */}
                {activeSelection ? (
                  <form
                    onSubmit={(e) => void handleConfirmBooking(e, item)}
                    data-testid="parent-conference-inline-confirm"
                    className="space-y-3 rounded-sm border border-ink-you/50 bg-paper p-3.5 print:hidden"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                          <Badge variant="secondary" className="text-xs">
                            {activeSelection.mode === "reschedule"
                              ? t.conference.rescheduleBtn
                              : t.conference.bookBtn}
                          </Badge>
                          <span className="ll-num font-semibold tabular-nums">
                            {event.eventDate} {activeSelection.slot.startTime}–
                            {activeSelection.slot.endTime}
                          </span>
                        </div>
                        {activeSelection.mode === "reschedule" ? (
                          <p className="text-xs text-ink-muted">
                            {tn("conference.rescheduleHint", "改约在同一事务内完成，若新时段已被约满则原预约保持不变。")}
                          </p>
                        ) : null}
                      </div>
                      <span className="ll-num text-xs tabular-nums text-ink-muted">
                        {note.length}/300
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      <Label
                        htmlFor={`parent-conf-note-${event.id}`}
                        className="text-xs text-ink-soft"
                      >
                        {tn("conference.noteLabel", "给老师的简短备注（选填，仅您与老师可见）")}
                      </Label>
                      <Textarea
                        id={`parent-conf-note-${event.id}`}
                        rows={2}
                        maxLength={300}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder={tn("conference.notePlaceholder", "例如：希望重点了解孩子近期数学解题思路与居家配合建议。")}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        data-testid="parent-conference-cancel-selection-btn"
                        onClick={() => setPendingSelection(null)}
                      >
                        {tn("conference.cancelSelection", "取消选择")}
                      </Button>
                      <Button
                        type="submit"
                        size="sm"
                        disabled={submitting}
                        data-testid="parent-conference-confirm-btn"
                      >
                        {submitting
                          ? tn("conference.submitting", "提交中...")
                          : activeSelection.mode === "reschedule"
                            ? tn("conference.confirmReschedule", "确认原子改约")
                            : tn("conference.confirmBook", "确认预约此时段")}
                      </Button>
                    </div>
                  </form>
                ) : null}
              </Paper>
              </div>
            );
          })}
        </div>
      )}

      {/* 取消预约确认 AlertDialog */}
      <AlertDialog
        open={Boolean(cancelBookingId)}
        onOpenChange={(open) => {
          if (!open) setCancelBookingId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tn("conference.cancelDialogTitle", "确认取消本次面谈预约？")}</AlertDialogTitle>
            <AlertDialogDescription>
              {tn("conference.cancelDialogDesc", "取消后该时段名额将立即释放给其他家庭，如仍需面谈可随时重新选择其他空档。")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tn("conference.keepBooking", "保留预约")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={cancelling}
              onClick={() => void handleConfirmCancel()}
            >
              {cancelling
                ? tn("conference.cancelling", "取消中...")
                : tn("conference.confirmCancel", "确认取消")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 线上会议站内入口工作台 */}
      {activeMeetingMounted && retainedActiveMeeting ? (
        <Suspense fallback={null}>
          <LazyInAppWebPreviewDialog
            open={Boolean(activeMeeting)}
            onOpenChange={(open) => {
              if (!open) setActiveMeeting(null);
            }}
            url={retainedActiveMeeting.url}
            title={retainedActiveMeeting.title}
            subtitle={retainedActiveMeeting.subtitle}
            mode="conference"
            testId="parent-conference-meeting-dialog"
          />
        </Suspense>
      ) : null}
    </Paper>
  );
}
