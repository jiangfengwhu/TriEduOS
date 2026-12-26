package service

import (
	"math"
	"slices"
)

// ScoreDistributionStats matches src/shared/types.ts ScoreDistributionStats.
type ScoreDistributionStats struct {
	Count  int     `json:"count"`
	Mean   float64 `json:"mean"`
	Median float64 `json:"median"`
	StdDev float64 `json:"stdDev"`
	Q1     float64 `json:"q1"`
	Q3     float64 `json:"q3"`
	IQR    float64 `json:"iqr"`
	Min    float64 `json:"min"`
	Max    float64 `json:"max"`
}

// ScoreTrendStats matches src/shared/types.ts ScoreTrendStats.
type ScoreTrendStats struct {
	Slope     float64 `json:"slope"`
	Intercept float64 `json:"intercept"`
	Direction string  `json:"direction"`
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func sortedQuantile(sorted []float64, p float64) float64 {
	n := len(sorted)
	if n == 0 {
		return 0
	}
	if n == 1 || p <= 0 {
		return sorted[0]
	}
	if p >= 1 {
		return sorted[n-1]
	}
	idx := float64(n) * p
	if idx == math.Floor(idx) {
		i := int(idx)
		return (sorted[i-1] + sorted[i]) / 2.0
	}
	return sorted[int(math.Ceil(idx))-1]
}

// ComputeScoreDistribution computes descriptive statistics matching simple-statistics.
func ComputeScoreDistribution(rawScores []float64) *ScoreDistributionStats {
	scores := make([]float64, 0, len(rawScores))
	for _, v := range rawScores {
		if !math.IsNaN(v) && !math.IsInf(v, 0) {
			scores = append(scores, v)
		}
	}
	if len(scores) == 0 {
		return nil
	}
	slices.Sort(scores)

	sum := 0.0
	for _, v := range scores {
		sum += v
	}
	avg := sum / float64(len(scores))

	var med float64
	mid := len(scores) / 2
	if len(scores)%2 == 0 {
		med = (scores[mid-1] + scores[mid]) / 2.0
	} else {
		med = scores[mid]
	}

	sd := 0.0
	if len(scores) >= 2 {
		varSum := 0.0
		for _, v := range scores {
			d := v - avg
			varSum += d * d
		}
		sd = math.Sqrt(varSum / float64(len(scores)))
	}

	q1 := sortedQuantile(scores, 0.25)
	q3 := sortedQuantile(scores, 0.75)
	iqr := 0.0
	if len(scores) >= 2 {
		iqr = q3 - q1
	}

	return &ScoreDistributionStats{
		Count:  len(scores),
		Mean:   round2(avg),
		Median: round2(med),
		StdDev: round2(sd),
		Q1:     round2(q1),
		Q3:     round2(q3),
		IQR:    round2(iqr),
		Min:    round2(scores[0]),
		Max:    round2(scores[len(scores)-1]),
	}
}

// ComputeStudentZScore computes a student's z-score and outlier flag (|z| >= 1.5).
func ComputeStudentZScore(value float64, dist *ScoreDistributionStats) (*float64, bool) {
	if dist == nil || dist.StdDev <= 0.0001 {
		return nil, false
	}
	z := round2((value - dist.Mean) / dist.StdDev)
	return &z, math.Abs(z) >= 1.5
}

// ComputeScoreTrendRegression computes linear regression slope/intercept/direction.
func ComputeScoreTrendRegression(scorePercents []float64) *ScoreTrendStats {
	valid := make([]float64, 0, len(scorePercents))
	for _, v := range scorePercents {
		if !math.IsNaN(v) && !math.IsInf(v, 0) {
			valid = append(valid, v)
		}
	}
	if len(valid) < 2 {
		return nil
	}

	n := float64(len(valid))
	sumX, sumY, sumXY, sumXX := 0.0, 0.0, 0.0, 0.0
	for i, y := range valid {
		x := float64(i)
		sumX += x
		sumY += y
		sumXY += x * y
		sumXX += x * x
	}
	denom := n*sumXX - sumX*sumX
	m := 0.0
	if math.Abs(denom) > 1e-12 {
		m = (n*sumXY - sumX*sumY) / denom
	}
	b := (sumY - m*sumX) / n

	slope := round2(m)
	intercept := round2(b)
	dir := "stable"
	if slope > 1.5 {
		dir = "improving"
	} else if slope < -1.5 {
		dir = "declining"
	}
	return &ScoreTrendStats{
		Slope:     slope,
		Intercept: intercept,
		Direction: dir,
	}
}

// ClusterStudentScores partitions scores into up to maxClusters 1D optimal clusters (Ckmeans DP).
func ClusterStudentScores(rawScores []float64, maxClusters int) [][]float64 {
	scores := make([]float64, 0, len(rawScores))
	unique := make(map[float64]struct{})
	for _, v := range rawScores {
		if !math.IsNaN(v) && !math.IsInf(v, 0) {
			scores = append(scores, v)
			unique[v] = struct{}{}
		}
	}
	n := len(scores)
	if n == 0 {
		return [][]float64{}
	}
	slices.Sort(scores)

	k := max(min(maxClusters, len(unique)), 1)
	if k == 1 {
		return [][]float64{scores}
	}

	// Prefix sums for O(1) within-cluster sum-of-squares cost(i, j)
	prefSum := make([]float64, n+1)
	prefSq := make([]float64, n+1)
	for i := range n {
		prefSum[i+1] = prefSum[i] + scores[i]
		prefSq[i+1] = prefSq[i] + scores[i]*scores[i]
	}
	cost := func(i, j int) float64 {
		cnt := float64(j - i + 1)
		s := prefSum[j+1] - prefSum[i]
		sq := prefSq[j+1] - prefSq[i]
		val := sq - (s*s)/cnt
		if val < 0 {
			return 0
		}
		return val
	}

	dp := make([][]float64, k+1)
	bt := make([][]int, k+1)
	for c := 0; c <= k; c++ {
		dp[c] = make([]float64, n)
		bt[c] = make([]int, n)
		for j := range n {
			dp[c][j] = math.Inf(1)
		}
	}
	for j := range n {
		dp[1][j] = cost(0, j)
		bt[1][j] = 0
	}
	for c := 2; c <= k; c++ {
		for j := c - 1; j < n; j++ {
			for i := c - 1; i <= j; i++ {
				cand := dp[c-1][i-1] + cost(i, j)
				if cand < dp[c][j] {
					dp[c][j] = cand
					bt[c][j] = i
				}
			}
		}
	}

	clusters := make([][]float64, k)
	right := n - 1
	for c := k; c >= 1; c-- {
		left := bt[c][right]
		cluster := make([]float64, right-left+1)
		copy(cluster, scores[left:right+1])
		clusters[c-1] = cluster
		right = left - 1
	}
	return clusters
}

// ==================== Gradebook Category Weights ====================

var ValidAssessmentCategories = []string{"homework", "quiz", "midterm", "final", "participation"}

func IsValidAssessmentCategory(cat string) bool {
	return slices.Contains(ValidAssessmentCategories, cat)
}

// ValidateGradebookWeights ensures category weights are non-negative, belong to valid categories,
// sum to 100% (within 0.01 tolerance), and missingCategoryPolicy is either "normalize" or "zero".
func ValidateGradebookWeights(weights map[string]float64, policy string) error {
	if policy != "" && policy != "normalize" && policy != "zero" {
		return &WeightValidationError{Message: "missingCategoryPolicy must be 'normalize' or 'zero'"}
	}
	if len(weights) == 0 {
		return &WeightValidationError{Message: "weights must not be empty"}
	}
	sum := 0.0
	for k, v := range weights {
		if !IsValidAssessmentCategory(k) {
			return &WeightValidationError{Message: "unsupported assessment category: " + k}
		}
		if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 || v > 100 {
			return &WeightValidationError{Message: "each category weight must be between 0 and 100"}
		}
		sum += v
	}
	if math.Abs(sum-100.0) > 0.01 {
		return &WeightValidationError{Message: "total category weights must equal 100%"}
	}
	return nil
}

type WeightValidationError struct {
	Message string
}

func (e *WeightValidationError) Error() string {
	return e.Message
}

// ValidateDropLowestRules verifies per-category drop-lowest counts are non-negative integers
// for supported assessment categories.
func ValidateDropLowestRules(rules map[string]int) error {
	for k, v := range rules {
		if !IsValidAssessmentCategory(k) {
			return &WeightValidationError{Message: "unsupported assessment category in dropLowestRules: " + k}
		}
		if v < 0 {
			return &WeightValidationError{Message: "dropLowestRules count must be a non-negative integer"}
		}
	}
	return nil
}

// ComputeCategoryAverageWithDropLowest drops the lowest dropCount scores from percents ONLY when
// len(percents) > dropCount. When len(percents) <= dropCount, all scores are kept intact to prevent
// zero-division or dropping every grade.
func ComputeCategoryAverageWithDropLowest(percents []float64, dropCount int) (float64, []float64, int) {
	if len(percents) == 0 {
		return 0, nil, 0
	}
	sorted := make([]float64, len(percents))
	copy(sorted, percents)
	slices.Sort(sorted)

	effectiveDrop := 0
	if dropCount > 0 && len(sorted) > dropCount {
		effectiveDrop = dropCount
	}
	kept := sorted[effectiveDrop:]
	sum := 0.0
	for _, p := range kept {
		sum += p
	}
	return round2(sum / float64(len(kept))), kept, effectiveDrop
}

// ComputeWeightedGrade calculates a student's weighted grade percentage and effective weights.
// - policy == "normalize" (default): redistributes weights proportionally across categories that have data.
// - policy == "zero": treats missing categories with weight > 0 as 0%.
func ComputeWeightedGrade(
	categoryAverages map[string]float64,
	weights map[string]float64,
	policy string,
) (*float64, map[string]float64) {
	if policy != "zero" {
		policy = "normalize"
	}
	effective := make(map[string]float64)
	if len(categoryAverages) == 0 || len(weights) == 0 {
		return nil, effective
	}

	if policy == "zero" {
		totalWeight := 0.0
		weightedSum := 0.0
		for cat, w := range weights {
			if w <= 0 {
				continue
			}
			totalWeight += w
			effective[cat] = round2(w)
			if avg, ok := categoryAverages[cat]; ok {
				weightedSum += avg * w
			}
		}
		if totalWeight <= 0 {
			return nil, effective
		}
		val := round2(weightedSum / totalWeight)
		return &val, effective
	}

	// policy == "normalize"
	activeWeightSum := 0.0
	for cat, w := range weights {
		if w <= 0 {
			continue
		}
		if _, ok := categoryAverages[cat]; ok {
			activeWeightSum += w
		}
	}
	if activeWeightSum <= 0 {
		return nil, effective
	}
	weightedSum := 0.0
	for cat, w := range weights {
		if w <= 0 {
			continue
		}
		if avg, ok := categoryAverages[cat]; ok {
			normW := (w / activeWeightSum) * 100.0
			effective[cat] = round2(normW)
			weightedSum += avg * (w / activeWeightSum)
		}
	}
	val := round2(weightedSum)
	return &val, effective
}
