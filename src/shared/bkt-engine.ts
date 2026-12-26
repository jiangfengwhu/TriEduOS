/**
 * Pure TypeScript 4-Parameter Bayesian Knowledge Tracing (BKT) & DAG Utilities.
 * Formula follows UC Berkeley CAHLR/pyBKT (MIT License):
 *   Given prior P(L_{n-1}) and parameters (P(T), P(G), P(S)):
 *   - Correct obs:  P(L|correct) = P(L)*(1 - P(S)) / (P(L)*(1 - P(S)) + (1 - P(L))*P(G))
 *   - Wrong obs:    P(L|wrong)   = P(L)*P(S)       / (P(L)*P(S)       + (1 - P(L))*(1 - P(G)))
 *   - Transition:   P(L_n)       = P(L|obs) + (1 - P(L|obs)) * P(T)
 */

export interface BktParameters {
  pInit: number;
  pTransit: number;
  pGuess: number;
  pSlip: number;
}

export interface BktState extends BktParameters {
  pKnow: number;
  attempts: number;
  correctCount: number;
}

export const DEFAULT_BKT_PARAMS: BktParameters = {
  pInit: 0.25,
  pTransit: 0.15,
  pGuess: 0.2,
  pSlip: 0.1,
};

export const MASTERY_THRESHOLD_MASTERED = 0.8;
export const MASTERY_THRESHOLD_DEVELOPING = 0.55;
export const WEAK_PREREQUISITE_THRESHOLD = 0.6;

export type MasteryBand = "mastered" | "developing" | "weak";

export function classifyMasteryBand(pKnow: number): MasteryBand {
  if (pKnow >= MASTERY_THRESHOLD_MASTERED) return "mastered";
  if (pKnow >= MASTERY_THRESHOLD_DEVELOPING) return "developing";
  return "weak";
}

export interface DagEdgeLike {
  sourceNodeId: string;
  targetNodeId: string;
}

/**
 * Traces all prerequisite ancestor nodes of `targetNodeId` whose BKT pKnow is below `threshold`.
 */
export function findWeakPrerequisites(
  targetNodeId: string,
  edges: DagEdgeLike[],
  masteryMap: Map<string, number>,
  threshold = WEAK_PREREQUISITE_THRESHOLD,
): string[] {
  const reverseAdj = new Map<string, string[]>();
  for (const edge of edges) {
    const list = reverseAdj.get(edge.targetNodeId) ?? [];
    list.push(edge.sourceNodeId);
    reverseAdj.set(edge.targetNodeId, list);
  }

  const visited = new Set<string>();
  const weakAncestors: string[] = [];
  const queue = [...(reverseAdj.get(targetNodeId) ?? [])];

  while (queue.length > 0) {
    const nodeId = queue.shift()!;
    if (visited.has(nodeId)) continue;
    visited.add(nodeId);
    const pKnow = masteryMap.get(nodeId) ?? DEFAULT_BKT_PARAMS.pInit;
    if (pKnow < threshold) {
      weakAncestors.push(nodeId);
    }
    for (const parent of reverseAdj.get(nodeId) ?? []) {
      if (!visited.has(parent)) {
        queue.push(parent);
      }
    }
  }

  return weakAncestors;
}
