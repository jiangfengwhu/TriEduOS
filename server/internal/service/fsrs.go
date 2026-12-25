package service

import (
	"fmt"
	"math"
	"time"
)

// FSRS card states matching ts-fsrs State enum.
const (
	FSRSStateNew        = 0
	FSRSStateLearning   = 1
	FSRSStateReview     = 2
	FSRSStateRelearning = 3
)

// FSRS rating values matching ts-fsrs Rating enum (1=Again, 2=Hard, 3=Good, 4=Easy).
const (
	FSRSRatingAgain = 1
	FSRSRatingHard  = 2
	FSRSRatingGood  = 3
	FSRSRatingEasy  = 4
)

// Default FSRS-5 parameters (matching ts-fsrs default weights & config).
var fsrsDefaultWeights = [19]float64{
	0.40255, 1.18385, 3.173, 15.69105,
	7.1949, 0.5345, 1.4604, 0.0046,
	1.54575, 0.1192, 1.01925, 1.9395,
	0.11, 0.29605, 2.2698, 0.2315,
	2.9898, 0.51655, 0.6621,
}

const (
	fsrsRequestRetention = 0.9
	fsrsMaxIntervalDays  = 365
	fsrsDecay            = -0.5
	// factor = 0.9^(1/decay) - 1 = 19/81
	fsrsFactor = 19.0 / 81.0
)

var (
	fsrsLearningStepsMinutes   = []int{1, 10}
	fsrsRelearningStepsMinutes = []int{10}
)

// FSRSCardInput holds the persisted FSRS fields for a mistake card.
type FSRSCardInput struct {
	DueAt         *time.Time
	State         int
	Stability     float64
	Difficulty    float64
	Reps          int
	Lapses        int
	ScheduledDays int
	LearningSteps int
	LastReviewAt  *time.Time
}

// MistakeFSRSState is the API JSON representation of a mistake's FSRS state.
type MistakeFSRSState struct {
	DueAt          *string `json:"dueAt"`
	State          int     `json:"state"`
	Stability      float64 `json:"stability"`
	Difficulty     float64 `json:"difficulty"`
	Reps           int     `json:"reps"`
	Lapses         int     `json:"lapses"`
	ScheduledDays  int     `json:"scheduledDays"`
	LearningSteps  int     `json:"learningSteps"`
	LastReviewAt   *string `json:"lastReviewAt"`
	Retrievability float64 `json:"retrievability"`
}

// FSRSPreviewOption represents a previewed next review schedule for one rating.
type FSRSPreviewOption struct {
	Rating          int    `json:"rating"`
	DueAt           string `json:"dueAt"`
	ScheduledDays   int    `json:"scheduledDays"`
	IntervalMinutes int    `json:"intervalMinutes"`
	IntervalLabelZh string `json:"intervalLabelZh"`
	IntervalLabelEn string `json:"intervalLabelEn"`
	NextState       int    `json:"nextState"`
}

// FSRSReviewOutcome is returned by ReviewMistakeCard.
type FSRSReviewOutcome struct {
	StateBefore          int
	FSRS                 MistakeFSRSState
	DueAtTime            time.Time
	DerivedMasteryStatus string
}

func round4(v float64) float64 {
	return math.Round(v*10000) / 10000
}

func clampDifficulty(d float64) float64 {
	if math.IsNaN(d) || math.IsInf(d, 0) {
		return 5.0
	}
	return math.Max(1.0, math.Min(10.0, d))
}

func clampStability(s float64) float64 {
	if math.IsNaN(s) || math.IsInf(s, 0) || s < 0.01 {
		return 0.01
	}
	return s
}

func fsrsInitStability(rating int) float64 {
	idx := rating - 1
	if idx < 0 {
		idx = 0
	}
	if idx > 3 {
		idx = 3
	}
	return clampStability(fsrsDefaultWeights[idx])
}

func fsrsInitDifficulty(rating int) float64 {
	w := fsrsDefaultWeights
	d := w[4] - math.Exp(w[5]*float64(rating-1)) + 1.0
	return clampDifficulty(d)
}

func fsrsNextDifficulty(d float64, rating int) float64 {
	w := fsrsDefaultWeights
	deltaD := -w[6] * float64(rating-3)
	nextD := d + deltaD*(10.0-d)/9.0
	// Mean reversion toward initial difficulty for Easy (rating=4)
	initD4 := fsrsInitDifficulty(FSRSRatingEasy)
	reverted := w[7]*initD4 + (1.0-w[7])*nextD
	return clampDifficulty(reverted)
}

func fsrsForgettingCurve(elapsedDays, stability float64) float64 {
	if stability <= 0 {
		return 0
	}
	if elapsedDays < 0 {
		elapsedDays = 0
	}
	r := math.Pow(1.0+fsrsFactor*elapsedDays/stability, fsrsDecay)
	if math.IsNaN(r) || math.IsInf(r, 0) {
		return 0
	}
	return math.Max(0, math.Min(1, r))
}

func fsrsNextInterval(stability float64) int {
	if stability <= 0 {
		return 1
	}
	ivl := stability / fsrsFactor * (math.Pow(fsrsRequestRetention, 1.0/fsrsDecay) - 1.0)
	days := int(math.Round(ivl))
	if days < 1 {
		days = 1
	}
	if days > fsrsMaxIntervalDays {
		days = fsrsMaxIntervalDays
	}
	return days
}

func fsrsShortTermStability(stability float64, rating int) float64 {
	w := fsrsDefaultWeights
	return clampStability(stability * math.Exp(w[17]*(float64(rating-3)+w[18])))
}

func fsrsNextRecallStability(d, s, r float64, rating int) float64 {
	w := fsrsDefaultWeights
	hardPenalty := 1.0
	if rating == FSRSRatingHard {
		hardPenalty = w[15]
	}
	easyBonus := 1.0
	if rating == FSRSRatingEasy {
		easyBonus = w[16]
	}
	inc := math.Exp(w[8]) *
		(11.0 - d) *
		math.Pow(s, -w[9]) *
		(math.Exp((1.0-r)*w[10]) - 1.0) *
		hardPenalty *
		easyBonus
	return clampStability(s * (1.0 + inc))
}

func fsrsNextForgetStability(d, s, r float64) float64 {
	w := fsrsDefaultWeights
	nextS := w[11] *
		math.Pow(d, -w[12]) *
		(math.Pow(s+1.0, w[13]) - 1.0) *
		math.Exp((1.0-r)*w[14])
	return clampStability(math.Min(nextS, s))
}

// ComputeRetrievability computes the probability of recall at `now` matching ts-fsrs.
func ComputeRetrievability(input FSRSCardInput, now time.Time) float64 {
	if input.State == FSRSStateNew || input.Reps <= 0 || input.LastReviewAt == nil || input.Stability <= 0 {
		return 0
	}
	elapsedDays := now.Sub(*input.LastReviewAt).Hours() / 24.0
	if elapsedDays < 0 {
		elapsedDays = 0
	}
	return round4(fsrsForgettingCurve(elapsedDays, input.Stability))
}

// DeriveMasteryStatusFromFSRS maps post-review FSRS state to mistake mastery status.
func DeriveMasteryStatusFromFSRS(state int, stability float64, rating int) string {
	if rating == FSRSRatingAgain || state == FSRSStateRelearning {
		return "unmastered"
	}
	if state == FSRSStateReview && stability >= 5 {
		return "mastered"
	}
	if rating == FSRSRatingEasy && stability >= 3 {
		return "mastered"
	}
	return "reviewing"
}

// ScoreRatioToFSRSRating maps a practice session score ratio [0,1] to an FSRS rating [1..4].
func ScoreRatioToFSRSRating(scoreRatio float64) int {
	if scoreRatio >= 0.95 {
		return FSRSRatingEasy
	}
	if scoreRatio >= 0.75 {
		return FSRSRatingGood
	}
	if scoreRatio >= 0.5 {
		return FSRSRatingHard
	}
	return FSRSRatingAgain
}

// FormatIntervalLabel formats a review interval in minutes for zh-CN or en locales.
func FormatIntervalLabel(intervalMinutes int, locale string) string {
	mins := intervalMinutes
	if mins < 1 {
		mins = 1
	}
	if mins < 60 {
		if locale == "en" {
			return fmt.Sprintf("%dm", mins)
		}
		return fmt.Sprintf("%d 分钟", mins)
	}
	hours := int(math.Round(float64(mins) / 60.0))
	if hours < 24 {
		if locale == "en" {
			return fmt.Sprintf("%dh", hours)
		}
		return fmt.Sprintf("%d 小时", hours)
	}
	days := int(math.Round(float64(mins) / 1440.0))
	if days < 30 {
		if locale == "en" {
			return fmt.Sprintf("%dd", days)
		}
		return fmt.Sprintf("%d 天", days)
	}
	months := math.Round((float64(days)/30.0)*10.0) / 10.0
	if locale == "en" {
		return fmt.Sprintf("%gmo", months)
	}
	return fmt.Sprintf("%g 个月", months)
}

// ReviewMistakeCard applies an FSRS-5 review transition for rating in {1, 2, 3, 4}.
func ReviewMistakeCard(input FSRSCardInput, rating int, now time.Time) FSRSReviewOutcome {
	now = now.UTC()
	isNew := input.Reps <= 0 && input.State == FSRSStateNew && input.LastReviewAt == nil
	stateBefore := input.State
	if isNew {
		stateBefore = FSRSStateNew
	}

	var (
		nextState         int
		nextStability     float64
		nextDifficulty    float64
		nextScheduledDays int
		nextLearningSteps int
		nextDue           time.Time
		nextReps          = input.Reps + 1
		nextLapses        = input.Lapses
	)

	elapsedDays := 0.0
	if input.LastReviewAt != nil {
		elapsedDays = now.Sub(*input.LastReviewAt).Hours() / 24.0
		if elapsedDays < 0 {
			elapsedDays = 0
		}
	}

	switch stateBefore {
	case FSRSStateNew:
		nextStability = fsrsInitStability(rating)
		nextDifficulty = fsrsInitDifficulty(rating)
		switch rating {
		case FSRSRatingAgain:
			nextState = FSRSStateLearning
			nextLearningSteps = 0
			nextScheduledDays = 0
			nextDue = now.Add(time.Duration(fsrsLearningStepsMinutes[0]) * time.Minute)
		case FSRSRatingHard:
			nextState = FSRSStateLearning
			nextLearningSteps = 0
			nextScheduledDays = 0
			// Average of first two learning steps (5.5m -> 5m)
			avgMins := (fsrsLearningStepsMinutes[0] + fsrsLearningStepsMinutes[len(fsrsLearningStepsMinutes)-1]) / 2
			if avgMins < 1 {
				avgMins = 5
			}
			nextDue = now.Add(time.Duration(avgMins) * time.Minute)
		case FSRSRatingGood:
			if len(fsrsLearningStepsMinutes) > 1 {
				nextState = FSRSStateLearning
				nextLearningSteps = 1
				nextScheduledDays = 0
				nextDue = now.Add(time.Duration(fsrsLearningStepsMinutes[1]) * time.Minute)
			} else {
				nextState = FSRSStateReview
				nextLearningSteps = 0
				nextScheduledDays = fsrsNextInterval(nextStability)
				nextDue = now.Add(time.Duration(nextScheduledDays) * 24 * time.Hour)
			}
		case FSRSRatingEasy:
			nextState = FSRSStateReview
			nextLearningSteps = 0
			nextScheduledDays = fsrsNextInterval(nextStability)
			nextDue = now.Add(time.Duration(nextScheduledDays) * 24 * time.Hour)
		}

	case FSRSStateLearning, FSRSStateRelearning:
		steps := fsrsLearningStepsMinutes
		if stateBefore == FSRSStateRelearning {
			steps = fsrsRelearningStepsMinutes
		}
		nextDifficulty = fsrsNextDifficulty(input.Difficulty, rating)
		if elapsedDays < 1.0 {
			nextStability = fsrsShortTermStability(clampStability(input.Stability), rating)
		} else {
			r := fsrsForgettingCurve(elapsedDays, clampStability(input.Stability))
			if rating == FSRSRatingAgain {
				nextStability = fsrsNextForgetStability(input.Difficulty, clampStability(input.Stability), r)
			} else {
				nextStability = fsrsNextRecallStability(input.Difficulty, clampStability(input.Stability), r, rating)
			}
		}

		switch rating {
		case FSRSRatingAgain:
			nextState = stateBefore
			nextLearningSteps = 0
			nextScheduledDays = 0
			nextDue = now.Add(time.Duration(steps[0]) * time.Minute)
		case FSRSRatingHard:
			nextState = stateBefore
			stepIdx := input.LearningSteps
			if stepIdx >= len(steps) {
				stepIdx = len(steps) - 1
			}
			if stepIdx < 0 {
				stepIdx = 0
			}
			nextLearningSteps = stepIdx
			nextScheduledDays = 0
			nextDue = now.Add(time.Duration(steps[stepIdx]) * time.Minute)
		case FSRSRatingGood:
			nextStep := input.LearningSteps + 1
			if nextStep < len(steps) {
				nextState = stateBefore
				nextLearningSteps = nextStep
				nextScheduledDays = 0
				nextDue = now.Add(time.Duration(steps[nextStep]) * time.Minute)
			} else {
				nextState = FSRSStateReview
				nextLearningSteps = 0
				nextScheduledDays = fsrsNextInterval(nextStability)
				nextDue = now.Add(time.Duration(nextScheduledDays) * 24 * time.Hour)
			}
		case FSRSRatingEasy:
			nextState = FSRSStateReview
			nextLearningSteps = 0
			nextScheduledDays = fsrsNextInterval(nextStability)
			nextDue = now.Add(time.Duration(nextScheduledDays) * 24 * time.Hour)
		}

	default: // FSRSStateReview
		s := clampStability(input.Stability)
		d := clampDifficulty(input.Difficulty)
		r := fsrsForgettingCurve(elapsedDays, s)
		nextDifficulty = fsrsNextDifficulty(d, rating)

		if rating == FSRSRatingAgain {
			nextLapses++
			nextStability = fsrsNextForgetStability(d, s, r)
			nextState = FSRSStateRelearning
			nextLearningSteps = 0
			nextScheduledDays = 0
			nextDue = now.Add(time.Duration(fsrsRelearningStepsMinutes[0]) * time.Minute)
		} else {
			if elapsedDays < 1.0 {
				nextStability = fsrsShortTermStability(s, rating)
			} else {
				nextStability = fsrsNextRecallStability(d, s, r, rating)
			}
			nextState = FSRSStateReview
			nextLearningSteps = 0
			nextScheduledDays = fsrsNextInterval(nextStability)
			if rating == FSRSRatingHard {
				// Ensure Hard interval <= Good interval
				goodS := fsrsNextRecallStability(d, s, r, FSRSRatingGood)
				goodIvl := fsrsNextInterval(goodS)
				if nextScheduledDays > goodIvl {
					nextScheduledDays = goodIvl
				}
			} else if rating == FSRSRatingEasy {
				goodS := fsrsNextRecallStability(d, s, r, FSRSRatingGood)
				goodIvl := fsrsNextInterval(goodS)
				if nextScheduledDays <= goodIvl {
					nextScheduledDays = goodIvl + 1
					if nextScheduledDays > fsrsMaxIntervalDays {
						nextScheduledDays = fsrsMaxIntervalDays
					}
				}
			}
			nextDue = now.Add(time.Duration(nextScheduledDays) * 24 * time.Hour)
		}
	}

	dueStr := nextDue.UTC().Format("2006-01-02T15:04:05.000Z")
	nowStr := now.UTC().Format("2006-01-02T15:04:05.000Z")

	retrievability := ComputeRetrievability(FSRSCardInput{
		DueAt:         &nextDue,
		State:         nextState,
		Stability:     nextStability,
		Difficulty:    nextDifficulty,
		Reps:          nextReps,
		Lapses:        nextLapses,
		ScheduledDays: nextScheduledDays,
		LearningSteps: nextLearningSteps,
		LastReviewAt:  &now,
	}, now)

	return FSRSReviewOutcome{
		StateBefore: stateBefore,
		DueAtTime:   nextDue,
		FSRS: MistakeFSRSState{
			DueAt:          &dueStr,
			State:          nextState,
			Stability:      round4(nextStability),
			Difficulty:     round4(nextDifficulty),
			Reps:           nextReps,
			Lapses:         nextLapses,
			ScheduledDays:  nextScheduledDays,
			LearningSteps:  nextLearningSteps,
			LastReviewAt:   &nowStr,
			Retrievability: retrievability,
		},
		DerivedMasteryStatus: DeriveMasteryStatusFromFSRS(nextState, nextStability, rating),
	}
}

// PreviewMistakeSchedule returns the 4-button preview schedule for a card.
func PreviewMistakeSchedule(input FSRSCardInput, now time.Time) map[int]FSRSPreviewOption {
	now = now.UTC()
	out := make(map[int]FSRSPreviewOption, 4)
	for _, rating := range []int{FSRSRatingAgain, FSRSRatingHard, FSRSRatingGood, FSRSRatingEasy} {
		outcome := ReviewMistakeCard(input, rating, now)
		intervalMins := int(math.Round(outcome.DueAtTime.Sub(now).Minutes()))
		if intervalMins < 1 {
			intervalMins = 1
		}
		out[rating] = FSRSPreviewOption{
			Rating:          rating,
			DueAt:           outcome.DueAtTime.UTC().Format("2006-01-02T15:04:05.000Z"),
			ScheduledDays:   outcome.FSRS.ScheduledDays,
			IntervalMinutes: intervalMins,
			IntervalLabelZh: FormatIntervalLabel(intervalMins, "zh-CN"),
			IntervalLabelEn: FormatIntervalLabel(intervalMins, "en"),
			NextState:       outcome.FSRS.State,
		}
	}
	return out
}
