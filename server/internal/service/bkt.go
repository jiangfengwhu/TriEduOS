package service

import "math"

// BKTState holds the 4-parameter Bayesian Knowledge Tracing state.
type BKTState struct {
	PKnow        float64
	PInit        float64
	PTransit     float64
	PGuess       float64
	PSlip        float64
	Attempts     int
	CorrectCount int
}

// Default BKT parameters matching src/shared/bkt-engine.ts.
const (
	DefaultBKTPInit    = 0.25
	DefaultBKTPTransit = 0.15
	DefaultBKTPGuess   = 0.2
	DefaultBKTPSlip    = 0.1
)

func clampProb(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return DefaultBKTPInit
	}
	return math.Max(0.001, math.Min(0.999, v))
}

// CreateInitialBKTState creates a default initial BKT state.
func CreateInitialBKTState() BKTState {
	return BKTState{
		PKnow:        DefaultBKTPInit,
		PInit:        DefaultBKTPInit,
		PTransit:     DefaultBKTPTransit,
		PGuess:       DefaultBKTPGuess,
		PSlip:        DefaultBKTPSlip,
		Attempts:     0,
		CorrectCount: 0,
	}
}

// UpdateBKTMastery computes posterior P(L_n) after a correct or incorrect observation.
func UpdateBKTMastery(state BKTState, isCorrect bool) BKTState {
	pL := clampProb(state.PKnow)
	pT := clampProb(state.PTransit)
	pG := clampProb(state.PGuess)
	pS := clampProb(state.PSlip)

	var pLGivenObs float64
	if isCorrect {
		num := pL * (1.0 - pS)
		den := num + (1.0-pL)*pG
		if den > 0 {
			pLGivenObs = num / den
		} else {
			pLGivenObs = pL
		}
	} else {
		num := pL * pS
		den := num + (1.0-pL)*(1.0-pG)
		if den > 0 {
			pLGivenObs = num / den
		} else {
			pLGivenObs = pL
		}
	}

	pNext := clampProb(pLGivenObs + (1.0-pLGivenObs)*pT)
	correctInc := 0
	if isCorrect {
		correctInc = 1
	}

	return BKTState{
		PKnow:        math.Round(pNext*100000) / 100000,
		PInit:        state.PInit,
		PTransit:     state.PTransit,
		PGuess:       state.PGuess,
		PSlip:        state.PSlip,
		Attempts:     state.Attempts + 1,
		CorrectCount: state.CorrectCount + correctInc,
	}
}

// DAGEdge represents a directed edge in the knowledge graph.
type DAGEdge struct {
	SourceNodeID string
	TargetNodeID string
}

// DetectDAGCycle checks whether adding (newSource -> newTarget) creates a cycle.
func DetectDAGCycle(existingEdges []DAGEdge, newSource, newTarget string) bool {
	if newSource == newTarget {
		return true
	}

	adj := make(map[string][]string, len(existingEdges))
	for _, e := range existingEdges {
		adj[e.SourceNodeID] = append(adj[e.SourceNodeID], e.TargetNodeID)
	}

	visited := make(map[string]struct{})
	stack := []string{newTarget}
	for len(stack) > 0 {
		curr := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if curr == newSource {
			return true
		}
		if _, seen := visited[curr]; seen {
			continue
		}
		visited[curr] = struct{}{}
		for _, next := range adj[curr] {
			if _, seen := visited[next]; !seen {
				stack = append(stack, next)
			}
		}
	}
	return false
}

// FindWeakPrerequisites traces all prerequisite ancestor nodes whose pKnow < threshold.
func FindWeakPrerequisites(targetNodeID string, edges []DAGEdge, masteryMap map[string]float64, threshold float64) []string {
	reverseAdj := make(map[string][]string, len(edges))
	for _, e := range edges {
		reverseAdj[e.TargetNodeID] = append(reverseAdj[e.TargetNodeID], e.SourceNodeID)
	}

	visited := make(map[string]struct{})
	weak := make([]string, 0)
	queue := append([]string(nil), reverseAdj[targetNodeID]...)

	for len(queue) > 0 {
		nodeID := queue[0]
		queue = queue[1:]
		if _, seen := visited[nodeID]; seen {
			continue
		}
		visited[nodeID] = struct{}{}
		pKnow, ok := masteryMap[nodeID]
		if !ok {
			pKnow = DefaultBKTPInit
		}
		if pKnow < threshold {
			weak = append(weak, nodeID)
		}
		for _, parent := range reverseAdj[nodeID] {
			if _, seen := visited[parent]; !seen {
				queue = append(queue, parent)
			}
		}
	}
	return weak
}

// Unified mastery thresholds matching src/shared/bkt-engine.ts.
const (
	MasteryThresholdMastered   = 0.80
	MasteryThresholdDeveloping = 0.55
	WeakPrerequisiteThreshold  = 0.60
)

// ClassifyMasteryBand returns "mastered", "developing", or "weak".
func ClassifyMasteryBand(pKnow float64) string {
	if pKnow >= MasteryThresholdMastered {
		return "mastered"
	}
	if pKnow >= MasteryThresholdDeveloping {
		return "developing"
	}
	return "weak"
}
