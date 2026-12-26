import { BellRing, ChevronDown, ChevronUp, ClipboardCheck } from "lucide-react";
import { useMemo, useState } from "react";
import type { AgentResultCardAction } from "../../../../shared/types";
import { useOptionalGlobalAgentStream } from "../../../agent/GlobalAgentProvider";
import { useI18n } from "../../../i18n/context";
import type { AgentActionTerminalEvent } from "../../../lib/agent-store";
import { AgentCardActionBar } from "../AgentCardActionBar";
import type { SpecializedCardProps } from "./TimetableConflictPreviewCard";

interface LeavePayloadItem {
  requestId: string;
  studentName?: string;
  leaveType?: string;
  startDate?: string;
  endDate?: string;
  reason?: string;
  status?: string;
  actions?: AgentResultCardAction[];
}

interface AnnouncementPayloadItem {
  announcementId: string;
  titleZh?: string;
  priority?: string;
  acknowledgedCount?: number;
  totalParents?: number;
  unreadParents?: number;
  reminded?: boolean;
  actions?: AgentResultCardAction[];
}

/**
 * 根据已落库的终态 HITL 动作，原地派生更新请假单状态与公告回执/催读状态。
 */
export function deriveApprovalCardOverlay(
  leaves: readonly LeavePayloadItem[],
  announcements: readonly AnnouncementPayloadItem[],
  terminalActionsById?: Record<string, AgentActionTerminalEvent>,
): {
  leaves: LeavePayloadItem[];
  announcements: AnnouncementPayloadItem[];
} {
  if (!terminalActionsById || Object.keys(terminalActionsById).length === 0) {
    return {
      leaves: [...leaves],
      announcements: [...announcements],
    };
  }

  const leaveStatusOverrides = new Map<string, string>();
  const remindedAnnouncements = new Set<string>();
  const ackedAnnouncements = new Set<string>();

  for (const ev of Object.values(terminalActionsById)) {
    if (ev.status !== "executed") continue;
    const mergedParams = {
      ...(ev.paramsSnapshot ?? {}),
      ...(ev.editedParams ?? {}),
    };
    if (ev.toolName === "review_leave_request") {
      const reqId =
        typeof mergedParams.requestId === "string" ? mergedParams.requestId.trim() : "";
      const decision =
        typeof mergedParams.decision === "string"
          ? mergedParams.decision.trim()
          : typeof ev.result?.decision === "string"
            ? ev.result.decision.trim()
            : "";
      if (reqId && (decision === "approved" || decision === "rejected")) {
        leaveStatusOverrides.set(reqId, decision);
      }
    } else if (ev.toolName === "remind_unread_parents") {
      const annId =
        typeof mergedParams.announcementId === "string" ? mergedParams.announcementId.trim() : "";
      if (annId) {
        remindedAnnouncements.add(annId);
      }
    } else if (ev.toolName === "acknowledge_parent_announcement") {
      const annId =
        typeof mergedParams.announcementId === "string" ? mergedParams.announcementId.trim() : "";
      if (annId) {
        ackedAnnouncements.add(annId);
      }
    }
  }

  const nextLeaves = leaves.map((lv) => {
    const overrideStatus = leaveStatusOverrides.get(lv.requestId);
    if (!overrideStatus) return lv;
    return {
      ...lv,
      status: overrideStatus,
      actions: [],
    };
  });

  const nextAnnouncements = announcements.map((ann) => {
    const isReminded = remindedAnnouncements.has(ann.announcementId);
    const isAcked = ackedAnnouncements.has(ann.announcementId);
    if (!isReminded && !isAcked) return ann;
    const total = ann.totalParents ?? 0;
    const prevAck = ann.acknowledgedCount ?? 0;
    const nextAck = isAcked ? (total > 0 ? Math.min(total, prevAck + 1) : prevAck + 1) : prevAck;
    const prevUnread = ann.unreadParents ?? Math.max(total - prevAck, 0);
    const nextUnread = isAcked ? Math.max(0, prevUnread - 1) : prevUnread;
    return {
      ...ann,
      acknowledgedCount: nextAck,
      unreadParents: nextUnread,
      reminded: isReminded || ann.reminded,
      actions: isAcked && nextUnread === 0 ? [] : ann.actions,
    };
  });

  return { leaves: nextLeaves, announcements: nextAnnouncements };
}

export default function ApprovalAndReminderCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const { t, locale } = useI18n();
  const isEn = locale === "en";
  const leaveTypeLabels: Record<string, string> = {
    sick: t.agent.cardApprovalLeaveTypeSick,
    personal: t.agent.cardApprovalLeaveTypePersonal,
    other: t.agent.cardApprovalLeaveTypeOther,
  };
  const leaveStatusLabels: Record<string, string> = {
    pending: t.agent.cardApprovalStatusPending,
    approved: t.agent.cardApprovalStatusApproved,
    rejected: t.agent.cardApprovalStatusRejected,
    cancelled: t.agent.cardApprovalStatusCancelled,
  };
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;
  const rawLeaves = useMemo(
    () => (Array.isArray(payload.leaves) ? (payload.leaves as LeavePayloadItem[]) : []),
    [payload.leaves],
  );
  const rawAnnouncements = useMemo(
    () =>
      Array.isArray(payload.announcements)
        ? (payload.announcements as AnnouncementPayloadItem[])
        : [],
    [payload.announcements],
  );
  const truncated = payload.truncated === true;

  const agentStream = useOptionalGlobalAgentStream();
  const terminalActionsById = agentStream?.terminalActionsById;

  const { leaves, announcements } = useMemo(
    () => deriveApprovalCardOverlay(rawLeaves, rawAnnouncements, terminalActionsById),
    [rawLeaves, rawAnnouncements, terminalActionsById],
  );

  const [showAllLeaves, setShowAllLeaves] = useState(false);
  const [showAllAnns, setShowAllAnns] = useState(false);

  const visibleLeaves = showAllLeaves ? leaves : leaves.slice(0, 5);
  const visibleAnns = showAllAnns ? announcements : announcements.slice(0, 5);

  return (
    <div
      data-testid="agent-card-approval-reminder"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <ClipboardCheck className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || t.agent.cardApprovalTitle}
          </h4>
        </div>
        <span className="shrink-0 rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--role-soft-ink)]">
          {t.agent.cardApprovalSummaryBadge
            .replace("{leaves}", String(leaves.length))
            .replace("{announcements}", String(announcements.length))}
        </span>
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {leaves.length > 0 && (
        <div className="mt-2 space-y-1.5 border-t border-[var(--surface-border)] pt-2">
          <p className="text-[10px] font-semibold text-[var(--ink-muted)]">
            {t.agent.cardApprovalLeavesHeading}
          </p>
          {visibleLeaves.map((lv) => {
            const isPending = lv.status === "pending";
            const leaveTypeLabel =
              leaveTypeLabels[lv.leaveType ?? ""] ||
              lv.leaveType ||
              t.agent.cardApprovalLeaveTypeDefault;
            const statusLabel =
              leaveStatusLabels[lv.status ?? ""] ||
              lv.status ||
              t.agent.cardApprovalStatusPending;
            return (
              <div
                key={lv.requestId}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate font-semibold text-[var(--ink-primary)]">
                    {isEn
                      ? `${lv.studentName || lv.requestId} (${leaveTypeLabel})`
                      : `${lv.studentName || lv.requestId}（${leaveTypeLabel}）`}
                  </span>
                  <span
                    className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                      isPending
                        ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                        : lv.status === "approved"
                          ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                          : "border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]"
                    }`}
                  >
                    {statusLabel}
                  </span>
                </div>
                <p className="mt-0.5 break-words text-[10px] text-[var(--ink-secondary)]">
                  {lv.startDate} ~ {lv.endDate}
                  {lv.reason ? ` · ${lv.reason}` : ""}
                </p>
                {Array.isArray(lv.actions) && lv.actions.length > 0 && (
                  <AgentCardActionBar
                    card={card}
                    actions={lv.actions}
                    followUpChips={[]}
                    onAction={onAction}
                    onFollowUp={onFollowUp}
                    compact
                  />
                )}
              </div>
            );
          })}
          {leaves.length > 5 && (
            <button
              type="button"
              onClick={() => setShowAllLeaves((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--role-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {showAllLeaves ? (
                <>
                  <ChevronUp className="h-3 w-3" />
                  <span>{t.agent.cardApprovalCollapseLeaves}</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-3 w-3" />
                  <span>
                    {t.agent.cardApprovalExpandLeaves.replace("{count}", String(leaves.length))}
                  </span>
                </>
              )}
            </button>
          )}
        </div>
      )}

      {announcements.length > 0 && (
        <div className="mt-2 space-y-1.5 border-t border-[var(--surface-border)] pt-2">
          <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--ink-muted)]">
            <BellRing className="h-3 w-3" aria-hidden="true" />
            <span>{t.agent.cardApprovalAnnouncementsHeading}</span>
          </p>
          {visibleAnns.map((ann) => {
            const total = ann.totalParents ?? 0;
            const ack = ann.acknowledgedCount ?? 0;
            const unread = ann.unreadParents ?? 0;
            const pct = total > 0 ? Math.round((ack / total) * 100) : 100;
            return (
              <div
                key={ann.announcementId}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate font-semibold text-[var(--ink-primary)]">
                    {ann.titleZh || ann.announcementId}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    {ann.reminded && (
                      <span className="rounded-full border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-info-ink)]">
                        {t.agent.cardApprovalRemindedBadge}
                      </span>
                    )}
                    <span
                      className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                        unread > 0
                          ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                          : "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                      }`}
                    >
                      {t.agent.cardApprovalReadCount
                        .replace("{ack}", String(ack))
                        .replace("{total}", String(total))}
                    </span>
                  </div>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-border)]">
                  <div
                    className="h-full rounded-full bg-[var(--role-primary)]"
                    style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
                  />
                </div>
                {Array.isArray(ann.actions) && ann.actions.length > 0 && (
                  <AgentCardActionBar
                    card={card}
                    actions={ann.actions}
                    followUpChips={[]}
                    onAction={onAction}
                    onFollowUp={onFollowUp}
                    compact
                  />
                )}
              </div>
            );
          })}
          {announcements.length > 5 && (
            <button
              type="button"
              onClick={() => setShowAllAnns((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--role-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {showAllAnns ? (
                <>
                  <ChevronUp className="h-3 w-3" />
                  <span>{t.agent.cardApprovalCollapseAnnouncements}</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-3 w-3" />
                  <span>
                    {t.agent.cardApprovalExpandAnnouncements.replace(
                      "{count}",
                      String(announcements.length),
                    )}
                  </span>
                </>
              )}
            </button>
          )}
        </div>
      )}

      {truncated && (
        <p className="mt-2 text-[10px] text-[var(--ink-muted)]">
          {t.agent.cardApprovalTruncatedHint}
        </p>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
