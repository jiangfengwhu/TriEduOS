import {
  Calendar,
  CalendarCheck,
  CheckCircle2,
  Download,
  FilePlus2,
  Megaphone,
  Paperclip,
  Pin,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type SubmitEvent } from "react";
import type { DayOfWeek, LeaveRequest, LeaveType, ParentChildHubResponse } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import {
  acknowledgeAnnouncement,
  buildStorageDownloadUrl,
  cancelParentLeaveRequestApi,
  createParentLeaveRequestApi,
  fetchParentLeaveRequests,
  uploadStorageFile,
} from "../../lib/api";
import { formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { isAbortError } from "../../lib/useAsyncResource";
import { useConfirm } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { CardListSkeleton } from "../ui/Skeleton";
import { ParentUnlinkedGuard } from "./ParentUnlinkedGuard";

interface ParentTimetableNoticesPanelProps {
  hub: ParentChildHubResponse | null;
  currentUserId?: string;
  loading: boolean;
  hubError?: string | null;
  hasLinkedChild?: boolean;
  autoOpenLeaveModal?: boolean;
  onConsumeAutoOpenLeaveModal?: () => void;
  onRetry?: () => void;
  onChildLinked?: (studentId: string) => Promise<void>;
  onAnnouncementAcknowledged?: (announcementId: string, acknowledgedAt: string) => void;
}

const ORDERED_DAYS: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function getTodayDayOfWeek(): DayOfWeek {
  const jsDay = new Date().getDay(); // 0=Sun, 1=Mon...
  return jsDay === 0 ? "Sun" : ORDERED_DAYS[jsDay - 1];
}

export function ParentTimetableNoticesPanel({
  hub,
  currentUserId,
  loading,
  hubError,
  hasLinkedChild,
  autoOpenLeaveModal,
  onConsumeAutoOpenLeaveModal,
  onRetry,
  onChildLinked,
  onAnnouncementAcknowledged,
}: ParentTimetableNoticesPanelProps) {
  const { locale, t, pick } = useI18n();
  const confirm = useConfirm();
  const l9 = t.loop9;
  const leaveModalTitleId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const leaveSectionRef = useRef<HTMLElement | null>(null);
  const leavesSeqRef = useRef(0);
  const leavesAbortRef = useRef<AbortController | null>(null);
  const todayDay = useMemo(() => getTodayDayOfWeek(), []);
  const [selectedMobileDay, setSelectedMobileDay] = useState<DayOfWeek>(todayDay);
  const [ackingId, setAckingId] = useState<string | null>(null);
  const [ackError, setAckError] = useState<string | null>(null);
  const [localAckMap, setLocalAckMap] = useState<Record<string, string>>({});

  // Leave Request State
  const todayStr = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }, []);
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
  const [loadingLeaves, setLoadingLeaves] = useState(false);
  const [leaveModalOpen, setLeaveModalOpen] = useState(false);
  const [leaveType, setLeaveType] = useState<LeaveType>("sick");
  const [startDate, setStartDate] = useState(todayStr);
  const [endDate, setEndDate] = useState(todayStr);
  const [reason, setReason] = useState("");
  const [attachmentKey, setAttachmentKey] = useState<string | null>(null);
  const [attachmentName, setAttachmentName] = useState<string | null>(null);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [submittingLeave, setSubmittingLeave] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const [leaveNotice, setLeaveNotice] = useState<string | null>(null);

  const studentId = hub?.child.studentId;
  const activeStudentIdRef = useRef<string | undefined>(studentId);
  activeStudentIdRef.current = studentId;

  const loadLeaves = useCallback(
    async (targetStudentId?: string, externalSignal?: AbortSignal) => {
      const targetId = targetStudentId ?? activeStudentIdRef.current;
      if (!targetId) return;
      leavesAbortRef.current?.abort();
      const localController = externalSignal ? null : new AbortController();
      const signal = externalSignal ?? localController?.signal;
      if (localController) {
        leavesAbortRef.current = localController;
      }
      const seq = ++leavesSeqRef.current;
      setLoadingLeaves(true);
      setLeaveError(null);
      try {
        const res = await fetchParentLeaveRequests(targetId, signal);
        if (
          signal?.aborted ||
          seq !== leavesSeqRef.current ||
          activeStudentIdRef.current !== targetId
        ) {
          return;
        }
        setLeaveRequests(res.leaveRequests);
      } catch (err) {
        if (
          isAbortError(err) ||
          signal?.aborted ||
          seq !== leavesSeqRef.current ||
          activeStudentIdRef.current !== targetId
        ) {
          return;
        }
        setLeaveError(getLocalizedErrorMessage(err, t));
      } finally {
        if (
          !signal?.aborted &&
          seq === leavesSeqRef.current &&
          activeStudentIdRef.current === targetId
        ) {
          setLoadingLeaves(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    setLocalAckMap({});
    setLeaveNotice(null);
    setLeaveError(null);
    setAckError(null);
    setLeaveModalOpen(false);
    setReason("");
    setAttachmentKey(null);
    setAttachmentName(null);
    setLeaveRequests([]);
    if (!studentId) return;
    const controller = new AbortController();
    leavesAbortRef.current = controller;
    void loadLeaves(studentId, controller.signal);
    return () => {
      controller.abort();
      if (leavesAbortRef.current === controller) {
        leavesAbortRef.current = null;
      }
    };
  }, [studentId, loadLeaves]);

  useEffect(() => {
    if (!autoOpenLeaveModal || !studentId) return;
    setLeaveError(null);
    setLeaveModalOpen(true);
    leaveSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    onConsumeAutoOpenLeaveModal?.();
  }, [autoOpenLeaveModal, studentId, onConsumeAutoOpenLeaveModal]);

  async function handleUploadLeaveAttachment(file: File) {
    setUploadingAttachment(true);
    setLeaveError(null);
    try {
      const uploaded = await uploadStorageFile({
        file,
        category: "leave-attachments",
        scopeId: currentUserId || studentId || "parent",
      });
      setAttachmentKey(uploaded.object.key);
      setAttachmentName(file.name);
    } catch (err) {
      setLeaveError(getLocalizedErrorMessage(err, t));
    } finally {
      setUploadingAttachment(false);
    }
  }

  async function handleSubmitLeave(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!studentId || !reason.trim()) return;
    setSubmittingLeave(true);
    setLeaveError(null);
    setLeaveNotice(null);
    try {
      await createParentLeaveRequestApi(studentId, {
        leaveType,
        startDate,
        endDate,
        reason: reason.trim(),
        attachmentKey: attachmentKey ?? undefined,
        attachmentName: attachmentName ?? undefined,
      });
      setLeaveModalOpen(false);
      setReason("");
      setAttachmentKey(null);
      setAttachmentName(null);
      setLeaveNotice(l9.leaveSubmitSuccess);
      await loadLeaves();
    } catch (err) {
      setLeaveError(getLocalizedErrorMessage(err, t));
    } finally {
      setSubmittingLeave(false);
    }
  }

  async function handleCancelLeave(leaveId: string) {
    if (!studentId) return;
    const ok = await confirm({
      title: l9.leaveCancelConfirmTitle,
      description: l9.leaveCancelConfirmDesc,
      confirmLabel: l9.leaveCancelConfirmBtn,
      variant: "danger",
    });
    if (!ok) return;
    setCancellingId(leaveId);
    setLeaveError(null);
    try {
      await cancelParentLeaveRequestApi(studentId, leaveId);
      setLeaveNotice(l9.leaveCancelSuccess);
      await loadLeaves();
    } catch (err) {
      setLeaveError(getLocalizedErrorMessage(err, t));
    } finally {
      setCancellingId(null);
    }
  }

  async function handleConfirmReceipt(announcementId: string) {
    setAckingId(announcementId);
    setAckError(null);
    const optimisticTs = new Date().toISOString();
    setLocalAckMap((prev) => ({ ...prev, [announcementId]: optimisticTs }));
    try {
      const res = await acknowledgeAnnouncement(announcementId);
      setLocalAckMap((prev) => ({ ...prev, [announcementId]: res.acknowledgedAt }));
      onAnnouncementAcknowledged?.(announcementId, res.acknowledgedAt);
    } catch (err) {
      // Rollback optimistic update
      setLocalAckMap((prev) => {
        const next = { ...prev };
        delete next[announcementId];
        return next;
      });
      setAckError(getLocalizedErrorMessage(err, t));
    } finally {
      setAckingId(null);
    }
  }

  const dayLabel = (day: DayOfWeek): string => {
    const map: Record<DayOfWeek, string> = {
      Mon: t.teacher.ttDaysMon,
      Tue: t.teacher.ttDaysTue,
      Wed: t.teacher.ttDaysWed,
      Thu: t.teacher.ttDaysThu,
      Fri: t.teacher.ttDaysFri,
      Sat: t.teacher.ttDaysSat,
      Sun: t.teacher.ttDaysSun,
    };
    return map[day];
  };

  const attendanceLabel = (status: "present" | "late" | "absent" | "excused") => {
    if (status === "present") return t.common.statusPresent;
    if (status === "late") return t.common.statusLate;
    if (status === "absent") return t.common.statusAbsent;
    return t.common.statusExcused;
  };

  if (loading && !hub) {
    return (
      <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5">
        <CardListSkeleton count={3} />
      </div>
    );
  }

  if (hubError && !hub) {
    return <InlineErrorAlert message={hubError} retryLabel={t.common.retry} onRetry={onRetry} />;
  }

  if (!hub || hasLinkedChild === false) {
    return <ParentUnlinkedGuard onChildLinked={onChildLinked} />;
  }

  const groupedTimetable = ORDERED_DAYS.map((day) => ({
    day,
    slots: hub.timetable.filter((s) => s.dayOfWeek === day),
  })).filter((g) => g.slots.length > 0);

  const activeMobileDayGroup =
    groupedTimetable.find((g) => g.day === selectedMobileDay) ?? groupedTimetable[0] ?? null;

  return (
    <div className="space-y-6">
      {hubError && (
        <InlineErrorAlert message={hubError} retryLabel={t.common.retry} onRetry={onRetry} />
      )}

      {/* Weekly Timetable */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex items-center gap-2">
          <Calendar className="h-5 w-5 text-amber-600" />
          <h2 className="text-base font-semibold text-slate-900">{t.parent.timetableTitle}</h2>
        </div>

        {groupedTimetable.length === 0 ? (
          <p className="text-sm text-slate-500">{t.parent.timetableEmpty}</p>
        ) : (
          <>
            {/* Mobile Day-Tabbed View */}
            <div className="md:hidden">
              <div className="mb-3 flex flex-nowrap gap-1.5 overflow-x-auto pb-1">
                {groupedTimetable.map((group) => {
                  const isSelected = activeMobileDayGroup?.day === group.day;
                  const isToday = group.day === todayDay;
                  return (
                    <button
                      key={group.day}
                      type="button"
                      onClick={() => setSelectedMobileDay(group.day)}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                        isSelected
                          ? "border-amber-500 bg-amber-600 text-white"
                          : "border-slate-200 bg-slate-50 text-slate-700"
                      }`}
                    >
                      <span>{dayLabel(group.day)}</span>
                      {isToday && (
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                            isSelected ? "bg-white/20 text-white" : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {t.common.todayBadge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              {activeMobileDayGroup && (
                <div className="space-y-2 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                  {activeMobileDayGroup.slots.map((slot) => (
                    <div key={slot.id} className="rounded-lg bg-white p-3 text-xs shadow-2xs">
                      <p className="font-semibold text-slate-900">{slot.subject}</p>
                      <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                        {slot.startTime} - {slot.endTime}
                        {slot.room ? ` · ${slot.room}` : ""}
                      </p>
                      {slot.note && (
                        <p className="mt-1 text-[11px] text-slate-400">{slot.note}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Desktop Multi-Column Grid */}
            <div className="hidden gap-3 md:grid md:grid-cols-2 xl:grid-cols-5">
              {groupedTimetable.map((group) => {
                const isToday = group.day === todayDay;
                return (
                  <div
                    key={group.day}
                    className={`rounded-xl border p-3.5 ${
                      isToday
                        ? "border-amber-300 bg-amber-50/40"
                        : "border-slate-100 bg-slate-50/70"
                    }`}
                  >
                    <div className="mb-2.5 flex items-center justify-between gap-1">
                      <p className="text-xs font-bold text-amber-700">{dayLabel(group.day)}</p>
                      {isToday && (
                        <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          {t.common.todayBadge}
                        </span>
                      )}
                    </div>
                    <div className="space-y-2">
                      {group.slots.map((slot) => (
                        <div key={slot.id} className="rounded-lg bg-white p-2.5 text-xs shadow-2xs">
                          <p className="font-semibold text-slate-900">{slot.subject}</p>
                          <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                            {slot.startTime} - {slot.endTime}
                            {slot.room ? ` · ${slot.room}` : ""}
                          </p>
                          {slot.note && (
                            <p className="mt-1 text-[11px] text-slate-400">{slot.note}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Leave Requests Section */}
      <section ref={leaveSectionRef} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FilePlus2 className="h-5 w-5 text-amber-600" />
            <h2 className="text-base font-semibold text-slate-900">{l9.leaveTitle}</h2>
          </div>
          <button
            type="button"
            data-testid="request-leave-button"
            onClick={() => {
              setLeaveError(null);
              setLeaveModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-700"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            <span>{l9.leaveRequestBtn}</span>
          </button>
        </div>

        {leaveNotice && (
          <p className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700">
            {leaveNotice}
          </p>
        )}
        {leaveError && !leaveModalOpen && (
          <p className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
            {leaveError}
          </p>
        )}

        {loadingLeaves ? (
          <p className="text-xs text-slate-500">{t.common.loading}</p>
        ) : leaveRequests.length === 0 ? (
          <p className="text-sm text-slate-500">{l9.leaveEmpty}</p>
        ) : (
          <div className="space-y-2.5">
            {leaveRequests.map((lr) => {
              const statusBadge =
                lr.status === "approved"
                  ? "bg-emerald-100 text-emerald-700"
                  : lr.status === "rejected"
                    ? "bg-rose-100 text-rose-700"
                    : lr.status === "cancelled"
                      ? "bg-slate-100 text-slate-500"
                      : "bg-amber-100 text-amber-800";
              const statusText =
                lr.status === "approved"
                  ? l9.leaveStatusApproved
                  : lr.status === "rejected"
                    ? l9.leaveStatusRejected
                    : lr.status === "cancelled"
                      ? l9.leaveStatusCancelled
                      : l9.leaveStatusPending;
              return (
                <div
                  key={lr.id}
                  className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3.5"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md bg-amber-100/80 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                        {lr.leaveType === "sick" ? l9.leaveTypeSick : l9.leaveTypePersonal}
                      </span>
                      <span className="text-xs font-semibold text-slate-900 tabular-nums">
                        {lr.startDate} ~ {lr.endDate}
                      </span>
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusBadge}`}>
                        {statusText}
                      </span>
                    </div>
                    <p className="text-xs text-slate-700">{lr.reason}</p>
                    {lr.reviewNote && (
                      <p className="text-[11px] text-slate-500">
                        {l9.leaveReviewerNoteLabel}: {lr.reviewNote}
                      </p>
                    )}
                    {lr.attachmentKey && (
                      <a
                        href={buildStorageDownloadUrl(lr.attachmentKey, "inline")}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-50"
                      >
                        <Download className="h-3 w-3" />
                        <span>{lr.attachmentName || l9.leaveViewAttachment}</span>
                      </a>
                    )}
                  </div>
                  {lr.status === "pending" && (
                    <button
                      type="button"
                      disabled={cancellingId === lr.id}
                      onClick={() => void handleCancelLeave(lr.id)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                    >
                      {l9.leaveCancelBtn}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Request Leave Modal */}
      <Dialog
        open={leaveModalOpen}
        onClose={() => setLeaveModalOpen(false)}
        labelledBy={leaveModalTitleId}
        maxWidthClassName="max-w-md"
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <h3 id={leaveModalTitleId} className="text-base font-semibold text-slate-900">
            {l9.leaveModalTitle}
          </h3>
          <button
            type="button"
            onClick={() => setLeaveModalOpen(false)}
            aria-label={t.common.closeDialog}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={handleSubmitLeave} className="space-y-4 px-5 py-4">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              {l9.leaveTypeLabel}
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(["sick", "personal"] as const).map((tp) => (
                <button
                  key={tp}
                  type="button"
                  onClick={() => setLeaveType(tp)}
                  className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                    leaveType === tp
                      ? "border-amber-600 bg-amber-50 text-amber-900"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {tp === "sick" ? l9.leaveTypeSick : l9.leaveTypePersonal}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                {l9.leaveStartDateLabel}
              </label>
              <input
                type="date"
                required
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  if (e.target.value > endDate) setEndDate(e.target.value);
                }}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                {l9.leaveEndDateLabel}
              </label>
              <input
                type="date"
                required
                min={startDate}
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              {l9.leaveReasonLabel}
            </label>
            <textarea
              rows={3}
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={l9.leaveReasonPlaceholder}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              {l9.leaveAttachmentLabel}
            </label>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,application/pdf"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUploadLeaveAttachment(f);
                e.target.value = "";
              }}
            />
            {attachmentKey ? (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs">
                <span className="truncate font-medium text-amber-900">{attachmentName}</span>
                <button
                  type="button"
                  onClick={() => {
                    setAttachmentKey(null);
                    setAttachmentName(null);
                  }}
                  className="text-xs font-semibold text-rose-600 hover:underline"
                >
                  {l9.leaveRemoveAttachment}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={uploadingAttachment}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
              >
                <Paperclip className="h-3.5 w-3.5" />
                <span>{uploadingAttachment ? l9.leaveUploading : l9.leaveUploadBtn}</span>
              </button>
            )}
          </div>

          {leaveError && (
            <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {leaveError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setLeaveModalOpen(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {t.ai.close}
            </button>
            <button
              type="submit"
              disabled={submittingLeave || uploadingAttachment || !reason.trim()}
              className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
            >
              {submittingLeave ? l9.leaveSubmitting : l9.leaveSubmitBtn}
            </button>
          </div>
        </form>
      </Dialog>

      {/* Attendance & Announcements */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarCheck className="h-5 w-5 text-amber-600" />
              <h2 className="text-base font-semibold text-slate-900">
                {t.parent.attendanceSummaryTitle}
              </h2>
            </div>
            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
              {hub.attendanceSummary.rate}%
            </span>
          </div>

          <div className="mb-4 grid grid-cols-4 gap-2 text-center text-xs">
            <div className="rounded-xl bg-emerald-50 p-2">
              <p className="text-[11px] text-emerald-700">{t.parent.attendanceCountsPresent}</p>
              <p className="font-bold text-emerald-900">{hub.attendanceSummary.present}</p>
            </div>
            <div className="rounded-xl bg-amber-50 p-2">
              <p className="text-[11px] text-amber-700">{t.parent.attendanceCountsLate}</p>
              <p className="font-bold text-amber-900">{hub.attendanceSummary.late}</p>
            </div>
            <div className="rounded-xl bg-rose-50 p-2">
              <p className="text-[11px] text-rose-700">{t.parent.attendanceCountsAbsent}</p>
              <p className="font-bold text-rose-900">{hub.attendanceSummary.absent}</p>
            </div>
            <div className="rounded-xl bg-slate-100 p-2">
              <p className="text-[11px] text-slate-600">{t.parent.attendanceCountsExcused}</p>
              <p className="font-bold text-slate-900">{hub.attendanceSummary.excused}</p>
            </div>
          </div>

          <div className="space-y-2.5">
            {hub.attendanceRecords.length === 0 ? (
              <p className="text-sm text-slate-500">{t.common.noData}</p>
            ) : (
              hub.attendanceRecords.map((rec) => (
                <div
                  key={rec.id}
                  className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 text-sm"
                >
                  <div>
                    <p className="font-medium text-slate-900">{rec.recordDate}</p>
                    <p className="text-xs text-slate-500">{pick(rec.noteZh, rec.noteEn)}</p>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      rec.status === "present"
                        ? "bg-emerald-100 text-emerald-700"
                        : rec.status === "absent"
                          ? "bg-rose-100 text-rose-700"
                          : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {attendanceLabel(rec.status)}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex items-center gap-2">
            <Megaphone className="h-5 w-5 text-amber-600" />
            <h2 className="text-base font-semibold text-slate-900">{t.parent.noticesTitle}</h2>
          </div>
          {ackError && (
            <p className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              {ackError}
            </p>
          )}
          <div className="space-y-3">
            {hub.announcements.length === 0 ? (
              <p className="text-sm text-slate-500">{t.common.noData}</p>
            ) : (
              hub.announcements.map((ann) => {
                const isAcked = Boolean(ann.acknowledgedByMe || localAckMap[ann.id]);
                const ackTime = ann.acknowledgedAt ?? localAckMap[ann.id] ?? null;
                return (
                  <article
                    key={ann.id}
                    className="rounded-xl border border-slate-100 bg-slate-50/70 p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">
                        {pick(ann.titleZh, ann.titleEn)}
                      </h3>
                      <div className="flex shrink-0 items-center gap-1">
                        {ann.updatedAt && (
                          <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-700">
                            {t.loop7.announcementUpdatedBadge}
                          </span>
                        )}
                        {ann.isPinned && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                            <Pin className="h-3 w-3" />
                            {t.teacher.annPinnedBadge}
                          </span>
                        )}
                      </div>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600">
                      {pick(ann.bodyZh, ann.bodyEn)}
                    </p>
                    {ann.attachmentKey && (
                      <div className="mt-2">
                        <a
                          href={buildStorageDownloadUrl(ann.attachmentKey, "inline")}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-50"
                        >
                          <Download className="h-3 w-3" />
                          <span>{ann.attachmentName || t.loop7.announcementDownloadAttachment}</span>
                        </a>
                      </div>
                    )}
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-slate-400 tabular-nums">
                        {pick(ann.authorName, ann.authorNameEn)} ·{" "}
                        {formatLocalDate(ann.publishedAt, locale)}
                      </p>
                      {isAcked ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 tabular-nums">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>{t.parent.receiptConfirmedBadge}</span>
                          {ackTime && (
                            <span className="font-normal text-emerald-600">
                              · {formatLocalDate(ackTime, locale)}
                            </span>
                          )}
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={ackingId === ann.id}
                          onClick={() => void handleConfirmReceipt(ann.id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-amber-700 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          <span>
                            {ackingId === ann.id
                              ? t.parent.confirmingReceiptBtn
                              : t.parent.confirmReceiptBtn}
                          </span>
                        </button>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
