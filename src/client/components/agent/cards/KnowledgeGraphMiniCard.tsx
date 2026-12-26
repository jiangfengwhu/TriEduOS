import { ArrowRight, ChevronDown, ChevronUp, GitBranch } from "lucide-react";
import { useMemo, useState } from "react";
import type { AgentResultCardAction } from "../../../../shared/types";
import { useI18n } from "../../../i18n/context";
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
  const { t } = useI18n();
  const payload = (card.uiPayload ?? {}) as Record<string, unknown>;
  const nodes = useMemo(
    () => (Array.isArray(payload.nodes) ? (payload.nodes as KGNode[]) : []),
    [payload.nodes],
  );
  const edges = Array.isArray(payload.edges) ? (payload.edges as KGEdge[]) : [];
  const truncated = payload.truncated === true;
  const summaryObj =
    payload.summary && typeof payload.summary === "object"
      ? (payload.summary as Record<string, unknown>)
      : {};

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    nodes[0]?.id ?? null,
  );
  const [showAllNodes, setShowAllNodes] = useState(false);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? nodes[0] ?? null,
    [nodes, selectedNodeId],
  );

  // Dynamically retarget student practice / tutor actions to the currently focused node
  const resolvedActions = useMemo<AgentResultCardAction[] | undefined>(() => {
    if (!Array.isArray(card.actions) || !selectedNode) return card.actions;
    return card.actions.map((act) => {
      if (act.kind !== "invoke_tool" || !act.payload) return act;
      const toolName = typeof act.payload.toolName === "string" ? act.payload.toolName : "";
      if (
        toolName !== "generate_weak_point_practice" &&
        toolName !== "start_or_resume_socratic_tutor"
      ) {
        return act;
      }
      const prevArgs =
        act.payload.args && typeof act.payload.args === "object" && !Array.isArray(act.payload.args)
          ? (act.payload.args as Record<string, unknown>)
          : {};
      return {
        ...act,
        payload: {
          ...act.payload,
          args: {
            ...prevArgs,
            knowledgePoint: selectedNode.nameZh,
            ...(selectedNode.subjectZh ? { subject: selectedNode.subjectZh } : {}),
          },
        },
      };
    });
  }, [card.actions, selectedNode]);

  const nodeNameById = new Map<string, string>();
  for (const n of nodes) {
    if (n.id) nodeNameById.set(n.id, n.nameZh || n.id);
  }

  const weakCount = typeof summaryObj.weakCount === "number" ? summaryObj.weakCount : 0;
  const masteredCount = typeof summaryObj.masteredCount === "number" ? summaryObj.masteredCount : 0;
  const totalNodes = typeof summaryObj.totalNodes === "number" ? summaryObj.totalNodes : nodes.length;
  const visibleNodes = showAllNodes ? nodes : nodes.slice(0, 6);

  return (
    <div
      data-testid="agent-card-knowledge-graph-mini"
      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
          <h4 className="truncate text-xs font-semibold text-[var(--ink-primary)]">
            {card.title || t.agent.cardKgTitle}
          </h4>
        </div>
        <span className="shrink-0 rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--role-soft-ink)]">
          {t.agent.cardKgMasteredCount
            .replace("{mastered}", String(masteredCount))
            .replace("{total}", String(totalNodes))}
        </span>
      </div>

      {card.summary && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">{card.summary}</p>
      )}

      {nodes.length > 0 && (
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center justify-between text-[10px] text-[var(--ink-muted)]">
            <span>
              {t.agent.cardKgWeakPriorityHeading}
              {selectedNode
                ? ` · ${t.agent.cardKgFocusedTopic.replace("{topic}", selectedNode.nameZh)}`
                : ""}
            </span>
            {weakCount > 0 && (
              <span className="font-medium text-[var(--tone-danger-ink)]">
                {t.agent.cardKgWeakCount.replace("{count}", String(weakCount))}
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {visibleNodes.map((node) => {
              const pct = Math.round((node.pKnow ?? 0) * 100);
              const isSelected = selectedNode?.id === node.id;
              return (
                <button
                  key={node.id || node.nameZh}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setSelectedNodeId(node.id)}
                  className={`w-full rounded-lg border px-2 py-1.5 text-left text-[11px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${getBandStyle(node.masteryBand)} ${
                    isSelected ? "ring-2 ring-[var(--role-primary)] ring-offset-1" : "hover:opacity-90"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="min-w-0 truncate font-semibold">{node.nameZh}</span>
                    <span className="shrink-0 font-semibold tabular-nums">{pct}%</span>
                  </div>
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-border)]/60">
                    <div
                      className="h-full rounded-full bg-current transition-[width]"
                      style={{ width: `${Math.max(4, Math.min(100, pct))}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
          {nodes.length > 6 && (
            <button
              type="button"
              onClick={() => setShowAllNodes((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--role-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {showAllNodes ? (
                <>
                  <ChevronUp className="h-3 w-3" />
                  <span>{t.agent.cardKgCollapseNodes}</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-3 w-3" />
                  <span>
                    {t.agent.cardKgExpandNodes.replace("{count}", String(nodes.length))}
                  </span>
                </>
              )}
            </button>
          )}
        </div>
      )}

      {edges.length > 0 && (
        <div
          data-testid="agent-card-kg-edges"
          className="mt-2 space-y-1 border-t border-[var(--surface-border)] pt-2"
        >
          <p className="text-[10px] font-semibold text-[var(--ink-muted)]">
            {t.agent.cardKgPrerequisiteHeading}
          </p>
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

      {truncated && (
        <p className="mt-2 text-[10px] text-[var(--ink-muted)]">
          {t.agent.cardKgTruncatedHint}
        </p>
      )}

      <AgentCardActionBar
        card={card}
        actions={resolvedActions}
        onAction={onAction}
        onFollowUp={onFollowUp}
      />
    </div>
  );
}
