package service

import (
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestClampElapsedMs(t *testing.T) {
	if got := clampElapsedMs(nil); got != nil {
		t.Fatalf("expected nil for nil input, got %v", *got)
	}
	zero := 0
	if got := clampElapsedMs(&zero); got != nil {
		t.Fatalf("expected nil for 0ms, got %v", *got)
	}
	neg := -500
	if got := clampElapsedMs(&neg); got != nil {
		t.Fatalf("expected nil for negative ms, got %v", *got)
	}
	normal := 12500
	if got := clampElapsedMs(&normal); got == nil || *got != 12500 {
		t.Fatalf("expected 12500, got %v", got)
	}
	huge := 9999999
	if got := clampElapsedMs(&huge); got == nil || *got != maxReviewElapsedMs {
		t.Fatalf("expected clamped %d, got %v", maxReviewElapsedMs, got)
	}
}

func TestValidateUndoReviewWindow(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	if !ValidateUndoReviewWindow(now.Add(-2*time.Minute), now) {
		t.Fatalf("expected 2m ago to be within undo window")
	}
	if !ValidateUndoReviewWindow(now.Add(-5*time.Minute), now) {
		t.Fatalf("expected exactly 5m ago to be within undo window")
	}
	if ValidateUndoReviewWindow(now.Add(-5*time.Minute-time.Second), now) {
		t.Fatalf("expected 5m1s ago to be outside undo window")
	}
}

func TestComputeReviewStreakAndLast7Days(t *testing.T) {
	now := time.Date(2026, 12, 24, 15, 30, 0, 0, time.UTC)

	dayCounts := map[string]int{
		"2026-12-24": 5,
		"2026-12-23": 3,
		"2026-12-22": 2,
		"2026-12-20": 4, // gap on 12-21
	}
	if streak := repository.ComputeReviewStreakDays(dayCounts, now); streak != 3 {
		t.Fatalf("expected streak=3, got %d", streak)
	}

	// If today has 0 reviews, streak still counts consecutive days ending yesterday
	yesterdayCounts := map[string]int{
		"2026-12-23": 2,
		"2026-12-22": 1,
	}
	if streak := repository.ComputeReviewStreakDays(yesterdayCounts, now); streak != 2 {
		t.Fatalf("expected yesterday streak=2, got %d", streak)
	}

	if streak := repository.ComputeReviewStreakDays(map[string]int{}, now); streak != 0 {
		t.Fatalf("expected empty streak=0, got %d", streak)
	}

	series := repository.BuildLast7DaysSeries(dayCounts, now)
	if len(series) != 7 {
		t.Fatalf("expected 7 days, got %d", len(series))
	}
	if series[0].Date != "2026-12-18" || series[6].Date != "2026-12-24" || series[6].Count != 5 {
		t.Fatalf("unexpected 7-day series: %+v", series)
	}
}
