package agent

import (
	"testing"
	"time"
)

func TestParseCronAndNext_DailyWeekdaysShanghai(t *testing.T) {
	norm, sched, err := NormalizeCronExpr("  0   17  *  *  1-5 ")
	if err != nil {
		t.Fatalf("NormalizeCronExpr failed: %v", err)
	}
	if norm != "0 17 * * 1-5" {
		t.Fatalf("expected normalized cron '0 17 * * 1-5', got %q", norm)
	}

	_, loc, err := ResolveWorkflowLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("ResolveWorkflowLocation failed: %v", err)
	}

	// Friday 2026-12-25 17:00 CST -> next run should be Monday 2026-12-28 17:00 CST (09:00 UTC)
	fridayAt17 := time.Date(2026, 12, 25, 17, 0, 0, 0, loc)
	next, err := sched.Next(fridayAt17, loc)
	if err != nil {
		t.Fatalf("Next failed: %v", err)
	}
	want := time.Date(2026, 12, 28, 17, 0, 0, 0, loc).UTC()
	if !next.Equal(want) {
		t.Fatalf("expected next=%s, got %s", want.Format(time.RFC3339), next.Format(time.RFC3339))
	}
}

func TestParseCronAndNext_WeeklyFridayAndSunday7(t *testing.T) {
	_, loc, err := ResolveWorkflowLocation("")
	if err != nil {
		t.Fatalf("default location failed: %v", err)
	}

	sched, err := ParseCron("30 19 * * 5")
	if err != nil {
		t.Fatalf("ParseCron failed: %v", err)
	}
	// Friday 2026-12-25 19:00 CST -> same day 19:30 CST
	base := time.Date(2026, 12, 25, 19, 0, 0, 0, loc)
	next, err := sched.Next(base, loc)
	if err != nil {
		t.Fatalf("Next failed: %v", err)
	}
	want := time.Date(2026, 12, 25, 19, 30, 0, 0, loc).UTC()
	if !next.Equal(want) {
		t.Fatalf("expected %s, got %s", want, next)
	}

	// Sunday specified as 7
	sunSched, err := ParseCron("0 9 * * 7")
	if err != nil {
		t.Fatalf("ParseCron sunday=7 failed: %v", err)
	}
	sat := time.Date(2026, 12, 26, 10, 0, 0, 0, loc)
	sunNext, err := sunSched.Next(sat, loc)
	if err != nil {
		t.Fatalf("Next sunday failed: %v", err)
	}
	wantSun := time.Date(2026, 12, 27, 9, 0, 0, 0, loc).UTC()
	if !sunNext.Equal(wantSun) {
		t.Fatalf("expected sunday %s, got %s", wantSun, sunNext)
	}
}

func TestParseCronAndNext_StepAndList(t *testing.T) {
	sched, err := ParseCron("*/15 8,12 * * *")
	if err != nil {
		t.Fatalf("ParseCron step/list failed: %v", err)
	}
	base := time.Date(2026, 12, 26, 8, 15, 0, 0, time.UTC)
	next, err := sched.Next(base, time.UTC)
	if err != nil {
		t.Fatalf("Next failed: %v", err)
	}
	want := time.Date(2026, 12, 26, 8, 30, 0, 0, time.UTC)
	if !next.Equal(want) {
		t.Fatalf("expected %s, got %s", want, next)
	}
}

func TestParseCron_InvalidExpressions(t *testing.T) {
	invalid := []string{
		"",
		"* * *",
		"60 * * * *",
		"* 24 * * *",
		"* * 0 * *",
		"* * * 13 *",
		"* * * * 8",
		"*/0 * * * *",
		"5-2 * * * *",
		"abc * * * *",
	}
	for _, expr := range invalid {
		if _, err := ParseCron(expr); err == nil {
			t.Errorf("expected ParseCron(%q) to fail, but succeeded", expr)
		}
	}

	// Impossible date: Feb 31
	feb31, err := ParseCron("0 0 31 2 *")
	if err != nil {
		t.Fatalf("ParseCron(0 0 31 2 *) failed: %v", err)
	}
	if _, err := feb31.Next(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.UTC); err == nil {
		t.Fatalf("expected impossible Feb 31 cron to return error from Next")
	}

	if _, _, err := ResolveWorkflowLocation("Mars/Olympus_Mons"); err == nil {
		t.Fatalf("expected invalid timezone to fail")
	}
}

func TestCronMinIntervalAndValidation(t *testing.T) {
	base := time.Date(2026, 12, 26, 8, 0, 0, 0, time.UTC)

	tooFrequent := []struct {
		expr    string
		wantGap time.Duration
	}{
		{"* * * * *", time.Minute},
		{"*/5 * * * *", 5 * time.Minute},
		{"0,10 * * * *", 10 * time.Minute},
		{"5,55 * * * *", 10 * time.Minute}, // cross-hour boundary: :55 -> next hour :05
		{"0,14 9 * * 1", 14 * time.Minute},
	}
	for _, tc := range tooFrequent {
		sched, err := ParseCron(tc.expr)
		if err != nil {
			t.Fatalf("ParseCron(%q) failed: %v", tc.expr, err)
		}
		gap, err := sched.MinInterval(base, time.UTC)
		if err != nil {
			t.Fatalf("MinInterval(%q) failed: %v", tc.expr, err)
		}
		if gap != tc.wantGap {
			t.Errorf("MinInterval(%q) = %s, want %s", tc.expr, gap, tc.wantGap)
		}
		if err := sched.ValidateMinInterval(DefaultMinWorkflowInterval, base, time.UTC); err == nil {
			t.Errorf("expected ValidateMinInterval(%q, 15m) to fail, but succeeded", tc.expr)
		}
	}

	allowed := []string{
		"*/15 * * * *",
		"0,15,30,45 * * * *",
		"0 17 * * 1-5",
		"0 18 * * 5",
		"30 8,12,18 * * *",
	}
	for _, expr := range allowed {
		sched, err := ParseCron(expr)
		if err != nil {
			t.Fatalf("ParseCron(%q) failed: %v", expr, err)
		}
		if err := sched.ValidateMinInterval(DefaultMinWorkflowInterval, base, time.UTC); err != nil {
			t.Errorf("expected ValidateMinInterval(%q, 15m) to succeed, got %v", expr, err)
		}
	}
}
