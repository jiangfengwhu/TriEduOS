import { ArrowRight, GitBranch } from "lucide-react";
import { AgentCardActionBar } from "../AgentCardActionBar";
import type { SpecializedCardProps } from "./TimetableConflictPreviewCard";

interface KGNode {
  id: string;
  nameZh: string;
  subjectZh?: string;
  pKnow: number;
  masteryBand: string;
  mistakeCount?: number;
}

interface KGEdge {
  sourceNodeId: string;
  targetNodeId: string;
  relationType?: string;
}

function getBandStyle(band: string): string {
  switch (band) {
    case "mastered":
      return "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]";
    case "developing":
      return "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]";
    default:
      return "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]";
  }
}

export default function KnowledgeGraphMiniCard({
  card,
  onAction,
  onFollowUp,
}: SpecializedCardProps) {
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;
  const nodes = Array.isArray(payload.nodes) ? (payload.nodes as KGNode[]) : [];
  const edges = Array.isArray(payload.edges) ? (payload.edges as KGEdge[]) : [];
  const summaryObj =
    payload.summary && typeof payload.summary === "object"
      ? (payload.summary as Record<string, unknown>)
      : {};
  const nodeNameById = new Map<string, string>();
  for (const n of nodes) {
    if (n.id) nodeNameById.set(n.id, n.nameZh || n.id);
  }

  const weakCount = typeof summaryObj.weakCount === "number" ? summaryObj.weakCount : 0;
  const masteredCount = typeof summaryObj.masteredCount === "number" ? summaryObj.masteredCount : 0;
  const totalNodes = typeof summaryObj.totalNodes === "number" ? summaryObj.totalNodes : nodes.length;

  return (
    <div
      data-testid="agent-card-knowledge-graph-mini"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || "知识图谱诊断微视图"}
          </h4>
        </div>
        <span className="shrink-0 rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--role-soft-ink)]">
          {masteredCount}/{totalNodes} 已掌握
        </span>
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {nodes.length > 0 && (
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center justify-between text-[10px] text-[var(--ink-muted)]">
            <span>薄弱优先知识点</span>
            {weakCount > 0 && (
              <span className="font-medium text-[var(--tone-danger-ink)]">
                {weakCount} 项待突破
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {nodes.slice(0, 6).map((node) => {
              const pct = Math.round((node.pKnow ?? 0) * 100);
              return (
                <div
                  key={node.id || node.nameZh}
                  className={`rounded-lg border px-2 py-1.5 text-[11px] ${getBandStyle(node.masteryBand)}`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="min-w-0 truncate font-semibold">{node.nameZh}</span>
                    <span className="shrink-0 font-semibold tabular-nums">{pct}%</span>
                  </div>
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-border)]/60">
                    <div
                      className="h-full rounded-full bg-current transition-all"
                      style={{ width: `${Math.max(4, Math.min(100, pct))}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {edges.length > 0 && (
        <div
          data-testid="agent-card-kg-edges"
          className="mt-2 space-y-1 border-t border-[var(--surface-border)] pt-2"
        >
          <p className="text-[10px] font-semibold text-[var(--ink-muted)]">前置依赖链路</p>
          <div className="flex flex-wrap gap-1.5">
            {edges.slice(0, 6).map((edge, idx) => (
              <span
                key={`${edge.sourceNodeId}-${edge.targetNodeId}-${idx}`}
                className="inline-flex max-w-full items-center gap-1 rounded-md border border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)] px-2 py-0.5 text-[10px] text-[var(--tone-neutral-ink)]"
              >
                <span className="truncate">{nodeNameById.get(edge.sourceNodeId) || edge.sourceNodeId}</span>
                <ArrowRight className="h-2.5 w-2.5 shrink-0 opacity-70" aria-hidden="true" />
                <span className="truncate font-medium">
                  {nodeNameById.get(edge.targetNodeId) || edge.targetNodeId}
                </span>
              </span>
            ))}
          </div>
        </div>
      )}

      <AgentCardActionBar card={card} onAction={onAction} onFollowUp={onFollowUp} />
    </div>
  );
}
