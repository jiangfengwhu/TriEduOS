package service

import (
	"math"
	"sort"
	"strings"
)

// TeacherQuotaInput mirrors src/shared/types.ts TeacherQuotaAllocationInput.
type TeacherQuotaInput struct {
	Teachers     []TeacherQuotaSpec      `json:"teachers"`
	Requirements []SubjectQuotaSpec      `json:"requirements"`
}

type TeacherQuotaSpec struct {
	TeacherID         string   `json:"teacherId"`
	DisplayName       string   `json:"displayName,omitempty"`
	MaxWeeklyPeriods  int      `json:"maxWeeklyPeriods"`
	PreferredSubjects []string `json:"preferredSubjects,omitempty"`
}

type SubjectQuotaSpec struct {
	ClassID            string   `json:"classId"`
	Subject            string   `json:"subject"`
	WeeklyPeriods      int      `json:"weeklyPeriods"`
	EligibleTeacherIDs []string `json:"eligibleTeacherIds"`
}

type TeacherQuotaAssignment struct {
	ClassID   string `json:"classId"`
	Subject   string `json:"subject"`
	TeacherID string `json:"teacherId"`
	Periods   int    `json:"periods"`
}

type TeacherQuotaAllocationResult struct {
	Feasible     bool                     `json:"feasible"`
	Status       string                   `json:"status"`
	Assignments  []TeacherQuotaAssignment `json:"assignments"`
	TeacherLoads map[string]int           `json:"teacherLoads"`
}

type quotaCandidate struct {
	teacherIdx int
	teacherID  string
	score      float64
}

// AllocateTeacherQuotas solves the teacher weekly period quota assignment problem,
// maximizing subject preference & capacity score subject to maxWeeklyPeriods constraints.
// Matches allocateTeacherQuotasWithYALPS in src/shared/timetable-engine.ts.
func AllocateTeacherQuotas(input TeacherQuotaInput) TeacherQuotaAllocationResult {
	teacherLoads := make(map[string]int, len(input.Teachers))
	for _, t := range input.Teachers {
		teacherLoads[t.TeacherID] = 0
	}

	if len(input.Teachers) == 0 || len(input.Requirements) == 0 {
		return TeacherQuotaAllocationResult{
			Feasible:     true,
			Status:       "optimal",
			Assignments:  []TeacherQuotaAssignment{},
			TeacherLoads: teacherLoads,
		}
	}

	teacherIdxByID := make(map[string]int, len(input.Teachers))
	remainingCap := make([]int, len(input.Teachers))
	for i, t := range input.Teachers {
		teacherIdxByID[t.TeacherID] = i
		if t.MaxWeeklyPeriods > 0 {
			remainingCap[i] = t.MaxWeeklyPeriods
		}
	}

	// Build candidate list per requirement with identical scoring to YALPS model.
	reqCandidates := make([][]quotaCandidate, len(input.Requirements))
	for rIdx, req := range input.Requirements {
		var cands []quotaCandidate
		tOrder := 0
		for _, tid := range req.EligibleTeacherIDs {
			tIdx, ok := teacherIdxByID[tid]
			if !ok {
				continue
			}
			teacher := input.Teachers[tIdx]
			prefers := false
			reqSubjLower := strings.ToLower(strings.TrimSpace(req.Subject))
			for _, ps := range teacher.PreferredSubjects {
				if strings.ToLower(strings.TrimSpace(ps)) == reqSubjLower {
					prefers = true
					break
				}
			}
			base := 60.0
			if prefers {
				base = 100.0
			}
			score := base + float64(teacher.MaxWeeklyPeriods)*0.5 - float64(tOrder)*0.01
			cands = append(cands, quotaCandidate{
				teacherIdx: tIdx,
				teacherID:  tid,
				score:      score,
			})
			tOrder++
		}
		if len(cands) == 0 {
			return TeacherQuotaAllocationResult{
				Feasible:     false,
				Status:       "infeasible",
				Assignments:  []TeacherQuotaAssignment{},
				TeacherLoads: teacherLoads,
			}
		}
		// Sort candidates descending by score for fast branch-and-bound pruning.
		sort.Slice(cands, func(i, j int) bool {
			return cands[i].score > cands[j].score
		})
		reqCandidates[rIdx] = cands
	}

	// Order requirements by fewest candidates first, then largest weeklyPeriods (MRV heuristic).
	order := make([]int, len(input.Requirements))
	for i := range order {
		order[i] = i
	}
	sort.Slice(order, func(i, j int) bool {
		a, b := order[i], order[j]
		if len(reqCandidates[a]) != len(reqCandidates[b]) {
			return len(reqCandidates[a]) < len(reqCandidates[b])
		}
		return input.Requirements[a].WeeklyPeriods > input.Requirements[b].WeeklyPeriods
	})

	// Precompute optimistic upper bound from suffix max scores.
	suffixMax := make([]float64, len(order)+1)
	for i := len(order) - 1; i >= 0; i-- {
		suffixMax[i] = suffixMax[i+1] + reqCandidates[order[i]][0].score
	}

	bestScore := math.Inf(-1)
	bestFound := false
	bestAssign := make([]int, len(input.Requirements))
	curAssign := make([]int, len(input.Requirements))
	nodesVisited := 0
	const maxNodes = 250_000

	var dfs func(pos int, curScore float64)
	dfs = func(pos int, curScore float64) {
		if nodesVisited >= maxNodes {
			return
		}
		nodesVisited++

		if pos == len(order) {
			if !bestFound || curScore > bestScore {
				bestFound = true
				bestScore = curScore
				copy(bestAssign, curAssign)
			}
			return
		}
		if bestFound && curScore+suffixMax[pos] <= bestScore+1e-9 {
			return
		}

		rIdx := order[pos]
		periods := input.Requirements[rIdx].WeeklyPeriods
		for _, cand := range reqCandidates[rIdx] {
			if remainingCap[cand.teacherIdx] < periods {
				continue
			}
			remainingCap[cand.teacherIdx] -= periods
			curAssign[rIdx] = cand.teacherIdx
			dfs(pos+1, curScore+cand.score)
			remainingCap[cand.teacherIdx] += periods
		}
	}

	dfs(0, 0)

	if !bestFound {
		return TeacherQuotaAllocationResult{
			Feasible:     false,
			Status:       "infeasible",
			Assignments:  []TeacherQuotaAssignment{},
			TeacherLoads: teacherLoads,
		}
	}

	assignments := make([]TeacherQuotaAssignment, 0, len(input.Requirements))
	for rIdx, req := range input.Requirements {
		tIdx := bestAssign[rIdx]
		tid := input.Teachers[tIdx].TeacherID
		assignments = append(assignments, TeacherQuotaAssignment{
			ClassID:   req.ClassID,
			Subject:   req.Subject,
			TeacherID: tid,
			Periods:   req.WeeklyPeriods,
		})
		teacherLoads[tid] += req.WeeklyPeriods
	}

	return TeacherQuotaAllocationResult{
		Feasible:     true,
		Status:       "optimal",
		Assignments:  assignments,
		TeacherLoads: teacherLoads,
	}
}
