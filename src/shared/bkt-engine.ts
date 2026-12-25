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

function clampProb(value: number): number {
  if (!Number.isFinite(value)) return 0.25;
  return Math.max(0.001, Math.min(0.999, value));
}

export function createInitialBktState(params: Partial<BktParameters> = {}): BktState {
  const merged: BktParameters = {
    pInit: clampProb(params.pInit ?? DEFAULT_BKT_PARAMS.pInit),
    pTransit: clampProb(params.pTransit ?? DEFAULT_BKT_PARAMS.pTransit),
    pGuess: clampProb(params.pGuess ?? DEFAULT_BKT_PARAMS.pGuess),
    pSlip: clampProb(params.pSlip ?? DEFAULT_BKT_PARAMS.pSlip),
  };
  return {
    ...merged,
    pKnow: merged.pInit,
    attempts: 0,
    correctCount: 0,
  };
}

export function updateBktMastery(state: BktState, isCorrect: boolean): BktState {
  const pL = clampProb(state.pKnow);
  const pT = clampProb(state.pTransit);
  const pG = clampProb(state.pGuess);
  const pS = clampProb(state.pSlip);

  let pLGivenObs: number;
  if (isCorrect) {
    const num = pL * (1 - pS);
    const den = num + (1 - pL) * pG;
    pLGivenObs = den > 0 ? num / den : pL;
  } else {
    const num = pL * pS;
    const den = num + (1 - pL) * (1 - pG);
    pLGivenObs = den > 0 ? num / den : pL;
  }

  const pNext = clampProb(pLGivenObs + (1 - pLGivenObs) * pT);

  return {
    ...state,
    pKnow: Math.round(pNext * 100000) / 100000,
    attempts: state.attempts + 1,
    correctCount: state.correctCount + (isCorrect ? 1 : 0),
  };
}

export interface DagEdgeLike {
  sourceNodeId: string;
  targetNodeId: string;
}

/**
 * Checks whether adding directed edge (newSource -> newTarget) would introduce a cycle in the DAG.
 */
export function detectDagCycle(
  existingEdges: DagEdgeLike[],
  newSource: string,
  newTarget: string,
): boolean {
  if (newSource === newTarget) return true;

  const adj = new Map<string, string[]>();
  for (const edge of existingEdges) {
    const list = adj.get(edge.sourceNodeId) ?? [];
    list.push(edge.targetNodeId);
    adj.set(edge.sourceNodeId, list);
  }

  // If newSource is reachable from newTarget, adding newSource -> newTarget forms a cycle
  const visited = new Set<string>();
  const stack = [newTarget];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === newSource) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    const neighbors = adj.get(current) ?? [];
    for (const next of neighbors) {
      if (!visited.has(next)) {
        stack.push(next);
      }
    }
  }

  return false;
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
