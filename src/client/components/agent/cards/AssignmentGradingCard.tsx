import { ChevronDown, ChevronUp, ClipboardList, Sparkles } from "lucide-react";
import { useState } from "react";
import type { AgentResultCardAction } from "../../../../shared/types";
import { AgentCardActionBar } from "../AgentCardActionBar";
import type { SpecializedCardProps } from "./TimetableConflictPreviewCard";

interface SubmissionPayloadItem {
  submissionId?: string;
  studentId?: string;
  studentName?: string;
  status?: string;
  score?: number | null;
  aiSuggestedScore?: number | null;
  aiFeedback?: string;
  returnReason?: string;
  revisionCount?: number;
  submittedAt?: string | null;
  actions?: AgentResultCardAction[];
}

type StatusFilter = "all" | "submitted" | "returned" | "graded" | "pending";

const STATUS_META: Record<string, { label: string; badgeClass: string }> = {
  submitted: {
    label: "待批改",
    badgeClass:
      "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
  },
  returned: {
    label: "待订正",
    badgeClass:
      "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]",
  },
  graded: {
    label: "已批改",
    badgeClass:
      "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]",
  },
  pending: {
    label: "未提交",
    badgeClass:
      "border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]",
  },
};

export default function AssignmentGradingCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;
  const submissions = Array.isArray(payload.submissions)
    ? (payload.submissions as SubmissionPayloadItem[])
    : [];
  const counts =
    payload.counts && typeof payload.counts === "object"
      ? (payload.counts as Record<string, unknown>)
      : {};
  const assignment =
    payload.assignment && typeof payload.assignment === "object" && !Array.isArray(payload.assignment)
      ? (payload.assignment as Record<string, unknown>)
      : null;
  // 优先读取后端嵌套的 payload.assignment.maxScore，向下兼容旧卡片顶层 payload.maxScore
  const maxScore =
    typeof assignment?.maxScore === "number" && Number.isFinite(assignment.maxScore) && assignment.maxScore > 0
      ? assignment.maxScore
      : typeof payload.maxScore === "number" && Number.isFinite(payload.maxScore) && payload.maxScore > 0
        ? payload.maxScore
        : 100;
  const truncated = payload.truncated === true;

  const [filter, setFilter] = useState<StatusFilter>("all");
  const [showAll, setShowAll] = useState(false);

  const countSubmitted =
    typeof counts.submitted === "number"
      ? counts.submitted
      : submissions.filter((s) => s.status === "submitted").length;
  const countReturned =
    typeof counts.returned === "number"
      ? counts.returned
      : submissions.filter((s) => s.status === "returned").length;
  const countGraded =
    typeof counts.graded === "number"
      ? counts.graded
      : submissions.filter((s) => s.status === "graded").length;
  const countPending =
    typeof counts.pending === "number"
      ? counts.pending
      : submissions.filter((s) => !s.status || s.status === "pending").length;

  const filtered =
    filter === "all"
      ? submissions
      : submissions.filter((s) => (s.status || "pending") === filter);
  const visibleRows = showAll ? filtered : filtered.slice(0, 6);

  const filterTabs: Array<{ key: StatusFilter; label: string; count: number }> = [
    { key: "all", label: "全部", count: submissions.length },
    { key: "submitted", label: "待批改", count: countSubmitted },
    { key: "returned", label: "待订正", count: countReturned },
    { key: "graded", label: "已批改", count: countGraded },
    { key: "pending", label: "未提交", count: countPending },
  ];

  return (
    <div
      data-testid="agent-card-assignment-grading"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <ClipboardList className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || "作业提交与批改工作台"}
          </h4>
        </div>
        <span className="shrink-0 rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-medium tabular-nums text-[var(--role-soft-ink)]">
          满分 {maxScore}
        </span>
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {/* Status Filter Tabs */}
      <div
        role="tablist"
        aria-label="提交状态筛选"
        className="mt-2 flex flex-wrap items-center gap-1 border-t border-[var(--surface-border)] pt-2"
      >
        {filterTabs.map((tab) => {
          const active = filter === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setFilter(tab.key);
                setShowAll(false);
              }}
              className={`rounded-full border px-2 py-0.5 text-[10px] font-medium tabular-nums transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                active
                  ? "border-[var(--role-primary)] bg-[var(--role-primary)] text-white"
                  : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
              }`}
            >
              {tab.label} ({tab.count})
            </button>
          );
        })}
      </div>

      {/* Submission Rows */}
      <div className="mt-2 space-y-1.5">
        {visibleRows.length === 0 ? (
          <p className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2.5 py-2 text-center text-[11px] text-[var(--ink-muted)]">
            当前筛选条件下暂无学生记录。
          </p>
        ) : (
          visibleRows.map((sub, idx) => {
            const statusKey = sub.status || "pending";
            const meta = STATUS_META[statusKey] ?? STATUS_META.pending;
            const rowKey = sub.submissionId || sub.studentId || `sub-${idx}`;
            return (
              <div
                key={rowKey}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-semibold text-[var(--ink-primary)]">
                      {sub.studentName || sub.studentId || "未知学生"}
                    </span>
                    {typeof sub.score === "number" && (
                      <span className="shrink-0 text-[10px] font-semibold tabular-nums text-[var(--tone-success-ink)]">
                        {sub.score}/{maxScore}
                      </span>
                    )}
                  </div>
                  <span
                    className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}
                  >
                    {meta.label}
                  </span>
                </div>

                {typeof sub.aiSuggestedScore === "number" && (
                  <div className="mt-1 flex items-start gap-1 rounded-md border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2 py-1 text-[10px] text-[var(--tone-info-ink)]">
                    <Sparkles className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                    <div className="min-w-0 flex-1 break-words">
                      <span className="font-semibold tabular-nums">
                        AI 建议 {sub.aiSuggestedScore} 分
                      </span>
                      {sub.aiFeedback && <span className="ml-1">· {sub.aiFeedback}</span>}
                    </div>
                  </div>
                )}

                {sub.returnReason && (
                  <p className="mt-1 break-words text-[10px] text-[var(--tone-danger-ink)]">
                    订正说明：{sub.returnReason}
                  </p>
                )}

                {Array.isArray(sub.actions) && sub.actions.length > 0 && (
                  <AgentCardActionBar
                    card={card}
                    actions={sub.actions}
                    followUpChips={[]}
                    onAction={onAction}
                    onFollowUp={onFollowUp}
                    compact
                  />
                )}
              </div>
            );
          })
        )}

        {filtered.length > 6 && (
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--role-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            {showAll ? (
              <>
                <ChevronUp className="h-3 w-3" />
                <span>收起部分记录</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-3 w-3" />
                <span>展开全部 {filtered.length} 条记录</span>
              </>
            )}
          </button>
        )}
      </div>

      {truncated && (
        <p className="mt-2 text-[10px] text-[var(--ink-muted)]">
          列表已按上限截断，请前往作业批改工作区查看全部提交明细。
        </p>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
