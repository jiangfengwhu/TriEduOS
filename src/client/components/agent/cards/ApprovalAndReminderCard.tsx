import { BellRing, ChevronDown, ChevronUp, ClipboardCheck } from "lucide-react";
import { useState } from "react";
import type { AgentResultCardAction } from "../../../../shared/types";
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
  actions?: AgentResultCardAction[];
}

const LEAVE_TYPE_LABELS: Record<string, string> = {
  sick: "病假",
  personal: "事假",
  other: "其他",
};

const LEAVE_STATUS_LABELS: Record<string, string> = {
  pending: "待审批",
  approved: "已批准",
  rejected: "已驳回",
  cancelled: "已取消",
};

export default function ApprovalAndReminderCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;
  const leaves = Array.isArray(payload.leaves) ? (payload.leaves as LeavePayloadItem[]) : [];
  const announcements = Array.isArray(payload.announcements)
    ? (payload.announcements as AnnouncementPayloadItem[])
    : [];
  const truncated = payload.truncated === true;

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
            {card.title || "请假审批与公告回执"}
          </h4>
        </div>
        <span className="shrink-0 rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--role-soft-ink)]">
          {leaves.length} 请假 · {announcements.length} 公告
        </span>
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {leaves.length > 0 && (
        <div className="mt-2 space-y-1.5 border-t border-[var(--surface-border)] pt-2">
          <p className="text-[10px] font-semibold text-[var(--ink-muted)]">请假申请</p>
          {visibleLeaves.map((lv) => {
            const isPending = lv.status === "pending";
            const leaveTypeLabel =
              LEAVE_TYPE_LABELS[lv.leaveType ?? ""] || lv.leaveType || "请假";
            const statusLabel =
              LEAVE_STATUS_LABELS[lv.status ?? ""] || lv.status || "待审批";
            return (
              <div
                key={lv.requestId}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate font-semibold text-[var(--ink-primary)]">
                    {lv.studentName || lv.requestId}（{leaveTypeLabel}）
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
                  <span>收起部分请假单</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-3 w-3" />
                  <span>展开全部 {leaves.length} 条请假单</span>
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
            <span>公告回执</span>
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
                  <span
                    className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                      unread > 0
                        ? "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
                        : "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                    }`}
                  >
                    已读 {ack}/{total}
                  </span>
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
                  <span>收起部分公告</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-3 w-3" />
                  <span>展开全部 {announcements.length} 条公告</span>
                </>
              )}
            </button>
          )}
        </div>
      )}

      {truncated && (
        <p className="mt-2 text-[10px] text-[var(--ink-muted)]">
          列表已按上限截断，可前往班级事务工作区查看完整记录。
        </p>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
