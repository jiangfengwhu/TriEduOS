import {
  Calendar,
  CalendarCheck,
  CheckCircle2,
  Download,
  FilePlus2,
  Lock,
  Megaphone,
  Pin,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type SubmitEvent } from "react";
import type {
  DayOfWeek,
  LeaveDurationSlot,
  LeaveRequest,
  LeaveType,
  ParentChildHubResponse,
  TimetableOverrideType,
} from "../../../shared/types";
import {
  useAgentWorkspaceRefresh,
  useWorkspaceDraftConsumer,
} from "../../agent/useWorkspaceDraftConsumer";
import { AiPrefillBanner } from "../agent/AiPrefillBanner";
import { useI18n } from "../../i18n/context";
import { useIsSandbox } from "../../context/SandboxContext";
import { SandboxWriteGuard } from "../SandboxWriteGuard";
import {
  acknowledgeAnnouncement,
  buildStorageDownloadUrl,
  cancelParentLeaveRequestApi,
  createParentLeaveRequestApi,
  fetchParentLeaveRequests,
} from "../../lib/api";
import { formatLocalDate } from "../../lib/datetime";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { safeScrollIntoView } from "../../lib/motion";
import {
  getWeekDateKeys,
  mergeTimetableSlotsWithOverrides,
  type EffectiveTimetableSlot,
} from "../../lib/parent-hub";
import { isAbortError } from "../../lib/useAsyncResource";
import { useConfirm } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { FileUploadDropzone } from "../ui/FileUploadDropzone";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";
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
  focusEntityId?: string | null;
  onConsumeFocusEntity?: () => void;
}

const ORDERED_DAYS: DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function getTodayDayOfWeek(): DayOfWeek {
  const jsDay = new Date().getDay(); // 0=Sun, 1=Mon...
  return jsDay === 0 ? "Sun" : ORDERED_DAYS[jsDay - 1];
}

export interface ParentLeavesLoaderDeps {
  fetcher: (studentId: string, signal?: AbortSignal) => Promise<{ leaveRequests: LeaveRequest[] }>;
  getActiveStudentId: () => string | undefined;
  onLoadingChange: (loading: boolean) => void;
  onSuccess: (leaveRequests: LeaveRequest[]) => void;
  onError: (err: unknown) => void;
}

export interface ParentLeavesLoader {
  load: (targetStudentId?: string) => Promise<void>;
  abort: () => void;
}

/**
 * 家长端请假记录请求控制器：
 * 统一创建并托管 AbortController，先创建并记录新控制器再中止旧控制器，
 * 避免确定性自中止；在 finally 中依据最新序号与当前选中学生可靠复位加载态。
 */
export function createParentLeavesLoader(deps: ParentLeavesLoaderDeps): ParentLeavesLoader {
  let seqCounter = 0;
  let activeController: AbortController | null = null;

  const abort = () => {
    const prev = activeController;
    activeController = null;
    prev?.abort();
  };

  const load = async (targetStudentId?: string) => {
    const targetId = targetStudentId ?? deps.getActiveStudentId();
    if (!targetId) return;

    // 先保存旧控制器，再赋值新控制器并仅中止旧请求，杜绝自中止
    const previousController = activeController;
    const controller = new AbortController();
    activeController = controller;
    previousController?.abort();

    const seq = ++seqCounter;
    deps.onLoadingChange(true);
    try {
      const res = await deps.fetcher(targetId, controller.signal);
      if (
        controller.signal.aborted ||
        seq !== seqCounter ||
        deps.getActiveStudentId() !== targetId
      ) {
        return;
      }
      deps.onSuccess(res.leaveRequests);
    } catch (err) {
      if (
        isAbortError(err) ||
        controller.signal.aborted ||
        seq !== seqCounter ||
        deps.getActiveStudentId() !== targetId
      ) {
        return;
      }
      deps.onError(err);
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
      if (seq === seqCounter && deps.getActiveStudentId() === targetId) {
        deps.onLoadingChange(false);
      }
    }
  };

  return { load, abort };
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
  focusEntityId,
  onConsumeFocusEntity,
}: ParentTimetableNoticesPanelProps) {
  const { locale, t, pick } = useI18n();
  const isSandbox = useIsSandbox();
  const confirm = useConfirm();
  const l9 = t.loop9;
  const leaveModalTitleId = useId();
  const leaveSectionRef = useRef<HTMLElement | null>(null);
  const leavesLoaderRef = useRef<ParentLeavesLoader | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  const todayDay = useMemo(() => getTodayDayOfWeek(), []);
  const weekDateKeys = useMemo(() => getWeekDateKeys(), []);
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
  const [selectedLeaveClassId, setSelectedLeaveClassId] = useState<string>("");
  const [leaveType, setLeaveType] = useState<LeaveType>("sick");
  const [durationSlot, setDurationSlot] = useState<LeaveDurationSlot>("full_day");
  const [startDate, setStartDate] = useState(todayStr);
  const [endDate, setEndDate] = useState(todayStr);
  const [reason, setReason] = useState("");
  const [attachmentKey, setAttachmentKey] = useState<string | null>(null);
  const [attachmentName, setAttachmentName] = useState<string | null>(null);
  const [submittingLeave, setSubmittingLeave] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const [leaveNotice, setLeaveNotice] = useState<string | null>(null);
  const [highlightedEntityId, setHighlightedEntityId] = useState<string | null>(null);

  const studentId = hub?.child.studentId;
  const enrolledClasses = useMemo(() => hub?.enrolledClasses ?? [], [hub?.enrolledClasses]);
  const activeStudentIdRef = useRef<string | undefined>(studentId);
  activeStudentIdRef.current = studentId;

  useEffect(() => {
    setSelectedLeaveClassId((prev) =>
      prev && enrolledClasses.some((cls) => cls.id === prev)
        ? prev
        : (enrolledClasses[0]?.id ?? ""),
    );
  }, [enrolledClasses]);

  const leaveDraftConsumer = useWorkspaceDraftConsumer({
    sourceId: "parent-timetable-notices",
    contextLayer: null,
    targetTab: "attendance",
    formKeys: ["leave_request", "announcement_ack"],
    isReady: Boolean(hub),
    captureSnapshot: () => ({
      leaveModalOpen,
      leaveType,
      startDate,
      endDate,
      reason,
      selectedLeaveClassId,
      highlightedEntityId,
    }),
    restoreSnapshot: (snap) => {
      setLeaveModalOpen(snap.leaveModalOpen);
      setLeaveType(snap.leaveType);
      setStartDate(snap.startDate);
      setEndDate(snap.endDate);
      setReason(snap.reason);
      setSelectedLeaveClassId(snap.selectedLeaveClassId);
      setHighlightedEntityId(snap.highlightedEntityId);
    },
    onApplyDraft: (values, meta) => {
      if (meta.formKey === "announcement_ack") {
        const annId =
          typeof values.announcementId === "string" ? values.announcementId.trim() : "";
        const targetAnnId =
          annId ||
          hub?.announcements.find((a) => !a.acknowledgedByMe && !localAckMap[a.id])?.id ||
          hub?.announcements[0]?.id ||
          "";
        if (!targetAnnId) {
          return false;
        }
        setHighlightedEntityId(targetAnnId);
        window.setTimeout(() => {
          safeScrollIntoView(document.getElementById(`parent-announcement-${targetAnnId}`), {
            behavior: "smooth",
            block: "center",
          });
        }, 80);
        return true;
      }
      setLeaveModalOpen(true);
      if (values.leaveType === "sick" || values.leaveType === "personal") {
        setLeaveType(values.leaveType);
      }
      if (typeof values.startDate === "string" && values.startDate.trim()) {
        setStartDate(values.startDate.trim().slice(0, 10));
      }
      if (typeof values.endDate === "string" && values.endDate.trim()) {
        setEndDate(values.endDate.trim().slice(0, 10));
      }
      if (typeof values.reason === "string") {
        setReason(values.reason);
      }
      if (typeof values.classId === "string" && values.classId.trim()) {
        setSelectedLeaveClassId(values.classId.trim());
      }
      return true;
    },
  });

  useEffect(() => {
    if (!focusEntityId) return;
    const isAnn = Boolean(hub?.announcements.some((a) => a.id === focusEntityId));
    const isLeave = leaveRequests.some((lr) => lr.id === focusEntityId);
    if (!isAnn && !isLeave) return;
    setHighlightedEntityId(focusEntityId);
    const domId = isAnn ? `parent-announcement-${focusEntityId}` : `parent-leave-${focusEntityId}`;
    window.setTimeout(() => {
      safeScrollIntoView(document.getElementById(domId), { behavior: "smooth", block: "center" });
    }, 80);
    onConsumeFocusEntity?.();
  }, [focusEntityId, hub?.announcements, leaveRequests, onConsumeFocusEntity]);

  if (!leavesLoaderRef.current) {
    leavesLoaderRef.current = createParentLeavesLoader({
      fetcher: fetchParentLeaveRequests,
      getActiveStudentId: () => activeStudentIdRef.current,
      onLoadingChange: (isLoading) => setLoadingLeaves(isLoading),
      onSuccess: (items) => setLeaveRequests(items),
      onError: (err) => setLeaveError(getLocalizedErrorMessage(err, tRef.current)),
    });
  }

  const loadLeaves = useCallback(async (targetStudentId?: string) => {
    setLeaveError(null);
    await leavesLoaderRef.current?.load(targetStudentId);
  }, []);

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
    if (!studentId) {
      leavesLoaderRef.current?.abort();
      setLoadingLeaves(false);
      return;
    }
    void loadLeaves(studentId);
    return () => {
      leavesLoaderRef.current?.abort();
    };
  }, [studentId, loadLeaves]);

  useAgentWorkspaceRefresh(
    ["leaves", "announcements"],
    (detail) => {
      if (detail.toolName === "acknowledge_parent_announcement") {
        const annId =
          typeof detail.paramsSnapshot?.announcementId === "string"
            ? detail.paramsSnapshot.announcementId.trim()
            : "";
        if (annId) {
          const ackAt =
            typeof detail.result?.acknowledgedAt === "string" && detail.result.acknowledgedAt.trim()
              ? detail.result.acknowledgedAt.trim()
              : new Date().toISOString();
          setLocalAckMap((prev) => ({ ...prev, [annId]: ackAt }));
          onAnnouncementAcknowledged?.(annId, ackAt);
        }
      }
      if (detail.domains.includes("leaves") && studentId) {
        void loadLeaves(studentId);
      }
    },
    Boolean(studentId),
  );

  useEffect(() => {
    if (!autoOpenLeaveModal || !studentId) return;
    setLeaveError(null);
    setLeaveModalOpen(true);
    safeScrollIntoView(leaveSectionRef.current, { behavior: "smooth", block: "start" });
    onConsumeAutoOpenLeaveModal?.();
  }, [autoOpenLeaveModal, studentId, onConsumeAutoOpenLeaveModal]);

  async function handleSubmitLeave(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!studentId || !reason.trim()) return;
    setSubmittingLeave(true);
    setLeaveError(null);
    setLeaveNotice(null);
    try {
      await createParentLeaveRequestApi(studentId, {
        classId: selectedLeaveClassId || undefined,
        leaveType,
        durationSlot,
        startDate,
        endDate: durationSlot === "full_day" ? endDate : startDate,
        reason: reason.trim(),
        attachmentKey: attachmentKey ?? undefined,
        attachmentName: attachmentName ?? undefined,
      });
      setLeaveModalOpen(false);
      setReason("");
      setDurationSlot("full_day");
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

  async function handleCancelLeave(lr: LeaveRequest) {
    if (!studentId) return;
    const ok = await confirm({
      title: l9.leaveCancelConfirmTitle,
      description: `${lr.startDate} ~ ${lr.endDate} — ${l9.leaveCancelConfirmDesc}`,
      confirmLabel: l9.leaveCancelConfirmBtn,
      variant: "danger",
    });
    if (!ok) return;
    setCancellingId(lr.id);
    setLeaveError(null);
    try {
      await cancelParentLeaveRequestApi(studentId, lr.id);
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

  const groupedTimetable = ORDERED_DAYS.map((day) => {
    const baseSlots = hub.timetable.filter((s) => s.dayOfWeek === day);
    const mergedSlots = mergeTimetableSlotsWithOverrides(
      baseSlots,
      hub.timetableOverrides,
      weekDateKeys[day],
    );
    return {
      day,
      dateKey: weekDateKeys[day],
      slots: mergedSlots,
    };
  }).filter((g) => g.slots.length > 0);

  const overrideBadgeMeta = (overrideType: TimetableOverrideType) => {
    if (overrideType === "cancelled") {
      return {
        label: t.parent.timetableOverrideCancelled,
        cls: "bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]",
      };
    }
    if (overrideType === "substitute") {
      return {
        label: t.parent.timetableOverrideSubstitute,
        cls: "bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]",
      };
    }
    return {
      label: t.parent.timetableOverrideReschedule,
      cls: "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
    };
  };

  const renderTimetableSlotCard = (slot: EffectiveTimetableSlot, compact = false) => {
    const ovBadge = slot.overrideType ? overrideBadgeMeta(slot.overrideType) : null;
    const subTeacher = pick(slot.overrideTeacherName ?? "", slot.overrideTeacherNameEn ?? "");
    return (
      <div
        key={slot.id}
        data-override-type={slot.overrideType ?? undefined}
        className={`rounded-lg border text-xs shadow-2xs ${compact ? "p-2.5" : "p-3"} ${
          slot.isCancelled
            ? "border-[var(--surface-border)] bg-[var(--surface-muted)] opacity-75"
            : slot.overrideType
              ? "border-[var(--tone-warning-border)] bg-[var(--surface-card)]"
              : "border-[var(--surface-border-subtle)] bg-[var(--surface-card)]"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <p
            className={`font-semibold ${
              slot.isCancelled
                ? "text-[var(--ink-muted)] line-through"
                : "text-[var(--ink-primary)]"
            }`}
          >
            {slot.subject}
          </p>
          {ovBadge && (
            <span className={`rounded-full px-1.5 py-0.5 text-xs font-semibold ${ovBadge.cls}`}>
              {ovBadge.label}
            </span>
          )}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[var(--ink-muted)]">
          {slot.periodLabel && (
            <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
              {slot.periodLabel}
            </span>
          )}
          <span className="whitespace-nowrap tabular-nums">
            {slot.startTime} - {slot.endTime}
          </span>
          {slot.room && (
            <span className="inline-block whitespace-nowrap rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
              {slot.room}
            </span>
          )}
        </div>
        {slot.overrideType === "substitute" && subTeacher && (
          <p className="mt-1 text-xs font-medium text-[var(--tone-info-ink)]">
            {t.parent.timetableOverrideTeacherPrefix}: {subTeacher}
          </p>
        )}
        {slot.overrideReason && (
          <p className="mt-1 text-xs text-[var(--ink-secondary)]">{slot.overrideReason}</p>
        )}
        {slot.note && <p className="mt-1 text-xs text-[var(--ink-muted)]">{slot.note}</p>}
      </div>
    );
  };

  const activeMobileDayGroup =
    groupedTimetable.find((g) => g.day === selectedMobileDay) ?? groupedTimetable[0] ?? null;

  const isLeaveSectionCompact =
    !loadingLeaves && !leaveError && !leaveNotice && leaveRequests.length === 0;

  const durationSlotLabel = (slot?: LeaveDurationSlot) => {
    if (slot === "morning") return l9.leaveDurationMorning;
    if (slot === "afternoon") return l9.leaveDurationAfternoon;
    return l9.leaveDurationFullDay;
  };

  const leaveSectionElement = (
    <section
      ref={leaveSectionRef}
      className={`rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xs ${
        isLeaveSectionCompact ? "px-5 py-3.5" : "p-5"
      }`}
    >
      <div
        className={`flex flex-wrap items-center justify-between gap-2 ${
          isLeaveSectionCompact ? "" : "mb-4"
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <FilePlus2 className="h-5 w-5 text-[var(--role-primary)]" />
          <h2 className="text-base font-semibold text-[var(--ink-primary)]">{l9.leaveTitle}</h2>
          {isLeaveSectionCompact && (
            <span className="text-xs text-[var(--ink-muted)]">· {l9.leaveEmpty}</span>
          )}
        </div>
        <SandboxWriteGuard hint={t.auth.sandboxReadOnlyRequestLeaveHint}>
          <button
            type="button"
            data-testid="request-leave-button"
            disabled={isSandbox}
            aria-disabled={isSandbox || undefined}
            onClick={() => {
              setLeaveError(null);
              setLeaveModalOpen(true);
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:bg-[var(--role-primary-hover)] disabled:opacity-55 ${
              isSandbox ? "pointer-events-none" : ""
            }`}
          >
            {isSandbox ? (
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <FilePlus2 className="h-3.5 w-3.5" />
            )}
            <span>{l9.leaveRequestBtn}</span>
          </button>
        </SandboxWriteGuard>
      </div>

      {leaveNotice && (
        <p className="mb-3 rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3 py-2 text-xs font-medium text-[var(--tone-success-ink)]">
          {leaveNotice}
        </p>
      )}
      {leaveError && !leaveModalOpen && (
        <InlineErrorAlert
          message={leaveError}
          retryLabel={t.common.retry}
          onRetry={() => void loadLeaves()}
          className="mb-3"
        />
      )}

      {!isLeaveSectionCompact &&
        (loadingLeaves ? (
          <p className="text-xs text-[var(--ink-muted)]">{t.common.loading}</p>
        ) : leaveRequests.length === 0 ? (
          <p className="text-sm text-[var(--ink-muted)]">{l9.leaveEmpty}</p>
        ) : (
          <div className="space-y-2.5">
            {leaveRequests.map((lr) => {
              const statusBadge =
                lr.status === "approved"
                  ? "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                  : lr.status === "rejected"
                    ? "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                    : lr.status === "cancelled"
                      ? "bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]"
                      : "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]";
              const statusText =
                lr.status === "approved"
                  ? l9.leaveStatusApproved
                  : lr.status === "rejected"
                    ? l9.leaveStatusRejected
                    : lr.status === "cancelled"
                      ? l9.leaveStatusCancelled
                      : l9.leaveStatusPending;
              const isHighlighted = highlightedEntityId === lr.id;
              return (
                <div
                  key={lr.id}
                  id={`parent-leave-${lr.id}`}
                  className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3.5 transition ${
                    isHighlighted
                      ? "border-[var(--role-primary)] bg-[var(--role-soft)] ring-2 ring-[var(--role-primary)]/30"
                      : "border-[var(--surface-border)] bg-[var(--surface-muted)]"
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md bg-[var(--tone-warning-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--tone-warning-ink)]">
                        {lr.leaveType === "sick" ? l9.leaveTypeSick : l9.leaveTypePersonal}
                      </span>
                      <span className="whitespace-nowrap text-xs font-semibold text-[var(--ink-primary)] tabular-nums">
                        {lr.startDate} ~ {lr.endDate}
                      </span>
                      {lr.durationSlot && lr.durationSlot !== "full_day" && (
                        <span className="rounded-md bg-[var(--tone-info-bg)] px-2 py-0.5 text-xs font-medium text-[var(--tone-info-ink)]">
                          {durationSlotLabel(lr.durationSlot)}
                        </span>
                      )}
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${statusBadge}`}>
                        {statusText}
                      </span>
                    </div>

                    {/* Visual Approval Progress Stepper */}
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--tone-success-bg)] px-2 py-0.5 font-medium text-[var(--tone-success-ink)]">
                        <CheckCircle2 className="h-3 w-3" />
                        <span>{l9.leaveStepSubmitted}</span>
                      </span>
                      <span className="text-[var(--ink-muted)]">→</span>
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 font-medium ${
                          lr.status === "pending"
                            ? "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)] ring-1 ring-[var(--tone-warning-border)]"
                            : lr.status === "cancelled"
                              ? "bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)] line-through"
                              : "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                        }`}
                      >
                        {l9.leaveStepReviewing}
                      </span>
                      <span className="text-[var(--ink-muted)]">→</span>
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 font-medium ${
                          lr.status === "approved"
                            ? "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                            : lr.status === "rejected"
                              ? "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                              : lr.status === "cancelled"
                                ? "bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]"
                                : "bg-[var(--surface-card)] text-[var(--ink-muted)]"
                        }`}
                      >
                        {lr.status === "approved"
                          ? l9.leaveStepApproved
                          : lr.status === "rejected"
                            ? l9.leaveStepRejected
                            : lr.status === "cancelled"
                              ? l9.leaveStepCancelled
                              : l9.leaveStatusPending}
                      </span>
                    </div>

                    <p className="text-xs text-[var(--ink-secondary)]">{lr.reason}</p>
                    {lr.reviewNote && (
                      <p className="text-xs text-[var(--ink-muted)]">
                        {l9.leaveReviewerNoteLabel}: {lr.reviewNote}
                      </p>
                    )}
                    {lr.attachmentKey && (
                      <a
                        href={buildStorageDownloadUrl(lr.attachmentKey, "inline")}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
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
                      onClick={() => void handleCancelLeave(lr)}
                      className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:border-[var(--tone-danger-border)] hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)] disabled:opacity-50"
                    >
                      {l9.leaveCancelBtn}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}
    </section>
  );

  return (
    <ContentFadeIn className="space-y-6">
      <AiPrefillBanner
        appliedDraft={leaveDraftConsumer.appliedDraft}
        canUndo={leaveDraftConsumer.canUndo}
        onUndo={leaveDraftConsumer.undoDraft}
        onDismiss={leaveDraftConsumer.dismissBanner}
      />
      {hubError && (
        <InlineErrorAlert message={hubError} retryLabel={t.common.retry} onRetry={onRetry} />
      )}

      {/* Weekly Timetable */}
      <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
        <div className="mb-4 flex items-center gap-2">
          <Calendar className="h-5 w-5 text-[var(--role-primary)]" />
          <h2 className="text-base font-semibold text-[var(--ink-primary)]">{t.parent.timetableTitle}</h2>
        </div>

        {groupedTimetable.length === 0 ? (
          <p className="text-sm text-[var(--ink-muted)]">{t.parent.timetableEmpty}</p>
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
                      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                        isSelected
                          ? "border-[var(--role-primary)] bg-[var(--role-primary)] text-[var(--role-primary-ink)]"
                          : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
                      }`}
                    >
                      <span>{dayLabel(group.day)}</span>
                      {isToday && (
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-xs ${
                            isSelected
                              ? "bg-[var(--role-primary-ink)]/20 text-[var(--role-primary-ink)]"
                              : "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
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
                <div className="space-y-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3">
                  {activeMobileDayGroup.slots.map((slot) => renderTimetableSlotCard(slot, false))}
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
                        ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]"
                        : "border-[var(--surface-border)] bg-[var(--surface-muted)]"
                    }`}
                  >
                    <div className="mb-2.5 flex items-center justify-between gap-1">
                      <p className="text-xs font-bold text-[var(--role-soft-ink)]">{dayLabel(group.day)}</p>
                      {isToday && (
                        <span className="whitespace-nowrap rounded-full border border-[var(--tone-warning-border)] bg-[var(--surface-card)] px-1.5 py-0.5 text-xs font-semibold text-[var(--tone-warning-ink)]">
                          {t.common.todayBadge}
                        </span>
                      )}
                    </div>
                    <div className="space-y-2">
                      {group.slots.map((slot) => renderTimetableSlotCard(slot, true))}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Leave Requests Section (rendered above notices when active records exist) */}
      {!isLeaveSectionCompact && leaveSectionElement}

      {/* Request Leave Modal */}
      <Dialog
        open={leaveModalOpen}
        onClose={() => setLeaveModalOpen(false)}
        labelledBy={leaveModalTitleId}
        maxWidthClassName="max-w-md"
      >
        <div className="flex items-center justify-between border-b border-[var(--surface-border)] px-5 py-4">
          <h3 id={leaveModalTitleId} className="text-base font-semibold text-[var(--ink-primary)]">
            {l9.leaveModalTitle}
          </h3>
          <button
            type="button"
            onClick={() => setLeaveModalOpen(false)}
            aria-label={t.common.closeDialog}
            className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={handleSubmitLeave} className="space-y-4 px-5 py-4">
          {enrolledClasses.length > 1 && (
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
                {l9.leaveClassLabel}
              </label>
              <select
                value={selectedLeaveClassId}
                onChange={(e) => setSelectedLeaveClassId(e.target.value)}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs text-[var(--ink-primary)]"
              >
                {enrolledClasses.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {pick(cls.className, cls.classNameEn)}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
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
                      ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                      : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  {tp === "sick" ? l9.leaveTypeSick : l9.leaveTypePersonal}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
              {l9.leaveDurationLabel}
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(["full_day", "morning", "afternoon"] as const).map((slot) => (
                <button
                  key={slot}
                  type="button"
                  onClick={() => {
                    setDurationSlot(slot);
                    if (slot !== "full_day") {
                      setEndDate(startDate);
                    }
                  }}
                  className={`rounded-xl border px-2.5 py-2 text-xs font-semibold transition ${
                    durationSlot === slot
                      ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                      : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  {durationSlotLabel(slot)}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                {l9.leaveStartDateLabel}
              </label>
              <input
                type="date"
                required
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  if (durationSlot !== "full_day" || e.target.value > endDate) {
                    setEndDate(e.target.value);
                  }
                }}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs text-[var(--ink-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
                {l9.leaveEndDateLabel}
              </label>
              <input
                type="date"
                required
                min={startDate}
                disabled={durationSlot !== "full_day"}
                value={durationSlot === "full_day" ? endDate : startDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs text-[var(--ink-primary)] disabled:opacity-60"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
              {l9.leaveReasonLabel}
            </label>
            <textarea
              rows={3}
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={l9.leaveReasonPlaceholder}
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs text-[var(--ink-primary)]"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[var(--ink-secondary)]">
              {l9.leaveAttachmentLabel}
            </label>
            {attachmentKey ? (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3 py-2 text-xs">
                <span className="truncate font-medium text-[var(--tone-warning-ink)]">{attachmentName}</span>
                <button
                  type="button"
                  onClick={() => {
                    setAttachmentKey(null);
                    setAttachmentName(null);
                  }}
                  className="text-xs font-semibold text-[var(--tone-danger-ink)] hover:underline"
                >
                  {l9.leaveRemoveAttachment}
                </button>
              </div>
            ) : (
              <FileUploadDropzone
                category="leave-attachments"
                scopeId={currentUserId || studentId || "parent"}
                compact
                disabled={submittingLeave}
                label={l9.leaveUploadBtn}
                onError={(msg) => setLeaveError(msg)}
                onUploaded={({ object, file }) => {
                  setAttachmentKey(object.key);
                  setAttachmentName(file.name);
                  setLeaveError(null);
                }}
              />
            )}
          </div>

          {leaveError && (
            <p className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-ink)]">
              {leaveError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setLeaveModalOpen(false)}
              className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
            >
              {t.ai.close}
            </button>
            <button
              type="submit"
              disabled={submittingLeave || !reason.trim()}
              className="rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-[var(--role-primary-ink)] hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
            >
              {submittingLeave ? l9.leaveSubmitting : l9.leaveSubmitBtn}
            </button>
          </div>
        </form>
      </Dialog>

      {/* Attendance & Announcements */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <CalendarCheck className="h-5 w-5 text-[var(--role-primary)]" />
                <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                  {t.parent.attendanceSummaryTitle}
                </h2>
              </div>
              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                {t.parent.attendanceWindowHint}
              </p>
            </div>
            <span className="rounded-full bg-[var(--tone-success-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--tone-success-ink)] tabular-nums">
              {hub.attendanceSummary.rate}%
            </span>
          </div>

          <div className="mb-4 grid grid-cols-4 gap-2 text-center text-xs tabular-nums">
            <div className="rounded-xl bg-[var(--tone-success-bg)] p-2">
              <p className="text-xs text-[var(--tone-success-ink)]">{t.parent.attendanceCountsPresent}</p>
              <p className="font-bold text-[var(--tone-success-ink)]">{hub.attendanceSummary.present}</p>
            </div>
            <div className="rounded-xl bg-[var(--tone-warning-bg)] p-2">
              <p className="text-xs text-[var(--tone-warning-ink)]">{t.parent.attendanceCountsLate}</p>
              <p className="font-bold text-[var(--tone-warning-ink)]">{hub.attendanceSummary.late}</p>
            </div>
            <div className="rounded-xl bg-[var(--tone-danger-bg)] p-2">
              <p className="text-xs text-[var(--tone-danger-ink)]">{t.parent.attendanceCountsAbsent}</p>
              <p className="font-bold text-[var(--tone-danger-ink)]">{hub.attendanceSummary.absent}</p>
            </div>
            <div className="rounded-xl bg-[var(--tone-neutral-bg)] p-2">
              <p className="text-xs text-[var(--tone-neutral-ink)]">{t.parent.attendanceCountsExcused}</p>
              <p className="font-bold text-[var(--ink-primary)]">{hub.attendanceSummary.excused}</p>
            </div>
          </div>

          <div className="space-y-2.5">
            {hub.attendanceRecords.length === 0 ? (
              <p className="text-sm text-[var(--ink-muted)]">{t.common.noData}</p>
            ) : (
              hub.attendanceRecords.map((rec) => (
                <div
                  key={rec.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3.5 text-sm"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="font-medium text-[var(--ink-primary)] tabular-nums">{rec.recordDate}</p>
                      <span className="rounded-md bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                        {rec.periodLabel?.trim() || t.parent.attendanceFullDayLabel}
                      </span>
                    </div>
                    {pick(rec.noteZh, rec.noteEn) && (
                      <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{pick(rec.noteZh, rec.noteEn)}</p>
                    )}
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      rec.status === "present"
                        ? "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                        : rec.status === "absent"
                          ? "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                          : rec.status === "excused"
                            ? "bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]"
                            : "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                    }`}
                  >
                    {attendanceLabel(rec.status)}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs">
          <div className="mb-4 flex items-center gap-2">
            <Megaphone className="h-5 w-5 text-[var(--role-primary)]" />
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">{t.parent.noticesTitle}</h2>
          </div>
          {ackError && (
            <p className="mb-3 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs font-medium text-[var(--tone-danger-ink)]">
              {ackError}
            </p>
          )}
          <div className="space-y-3">
            {hub.announcements.length === 0 ? (
              <p className="text-sm text-[var(--ink-muted)]">{t.common.noData}</p>
            ) : (
              hub.announcements.map((ann) => {
                const isAcked = Boolean(ann.acknowledgedByMe || localAckMap[ann.id]);
                const ackTime = ann.acknowledgedAt ?? localAckMap[ann.id] ?? null;
                return (
                  <article
                    key={ann.id}
                    id={`parent-announcement-${ann.id}`}
                    className={`rounded-xl border p-4 transition ${
                      highlightedEntityId === ann.id
                        ? "border-[var(--role-primary)] bg-[var(--role-soft)] ring-2 ring-[var(--role-primary)]/30"
                        : "border-[var(--surface-border)] bg-[var(--surface-muted)]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                        {pick(ann.titleZh, ann.titleEn)}
                      </h3>
                      <div className="flex shrink-0 items-center gap-1">
                        {ann.updatedAt && (
                          <span className="rounded-full bg-[var(--tone-info-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--tone-info-ink)]">
                            {t.loop7.announcementUpdatedBadge}
                          </span>
                        )}
                        {ann.isPinned && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--tone-warning-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--tone-warning-ink)]">
                            <Pin className="h-3 w-3" />
                            {t.teacher.annPinnedBadge}
                          </span>
                        )}
                      </div>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                      {pick(ann.bodyZh, ann.bodyEn)}
                    </p>
                    {ann.attachmentKey && (
                      <div className="mt-2">
                        <a
                          href={buildStorageDownloadUrl(ann.attachmentKey, "inline")}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                        >
                          <Download className="h-3 w-3" />
                          <span>{ann.attachmentName || t.loop7.announcementDownloadAttachment}</span>
                        </a>
                      </div>
                    )}
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-[var(--ink-muted)] tabular-nums">
                        {pick(ann.authorName, ann.authorNameEn)} ·{" "}
                        {formatLocalDate(ann.publishedAt, locale)}
                      </p>
                      {isAcked ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--tone-success-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--tone-success-ink)] tabular-nums">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>{t.parent.receiptConfirmedBadge}</span>
                          {ackTime && (
                            <span className="font-normal opacity-80">
                              · {formatLocalDate(ackTime, locale)}
                            </span>
                          )}
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={ackingId === ann.id}
                          onClick={() => void handleConfirmReceipt(ann.id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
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

      {/* Compact Leave Section rendered below Notices when no leave records exist */}
      {isLeaveSectionCompact && leaveSectionElement}
    </ContentFadeIn>
  );
}
