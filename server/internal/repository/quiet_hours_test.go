package repository

import (
	"testing"
	"time"
)

func TestIsWithinQuietHours(t *testing.T) {
	shanghai, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		shanghai = time.FixedZone("CST", 8*3600)
	}

	tests := []struct {
		name     string
		now      time.Time
		start    string
		end      string
		tz       string
		expected bool
	}{
		{
			name:     "cross-midnight late evening inside",
			now:      time.Date(2026, 12, 24, 22, 30, 0, 0, shanghai),
			start:    "22:00",
			end:      "07:00",
			tz:       "Asia/Shanghai",
			expected: true,
		},
		{
			name:     "cross-midnight exact start boundary inside",
			now:      time.Date(2026, 12, 24, 22, 0, 0, 0, shanghai),
			start:    "22:00",
			end:      "07:00",
			tz:       "Asia/Shanghai",
			expected: true,
		},
		{
			name:     "cross-midnight early morning inside",
			now:      time.Date(2026, 12, 25, 6, 59, 0, 0, shanghai),
			start:    "22:00",
			end:      "07:00",
			tz:       "Asia/Shanghai",
			expected: true,
		},
		{
			name:     "cross-midnight exact end boundary outside",
			now:      time.Date(2026, 12, 25, 7, 0, 0, 0, shanghai),
			start:    "22:00",
			end:      "07:00",
			tz:       "Asia/Shanghai",
			expected: false,
		},
		{
			name:     "cross-midnight daytime outside",
			now:      time.Date(2026, 12, 25, 14, 0, 0, 0, shanghai),
			start:    "22:00",
			end:      "07:00",
			tz:       "Asia/Shanghai",
			expected: false,
		},
		{
			name:     "UTC timestamp converted to Asia/Shanghai (15:00 UTC = 23:00 CST)",
			now:      time.Date(2026, 12, 24, 15, 0, 0, 0, time.UTC),
			start:    "22:00",
			end:      "07:00",
			tz:       "",
			expected: true,
		},
		{
			name:     "UTC timestamp converted to Asia/Shanghai (02:00 UTC = 10:00 CST)",
			now:      time.Date(2026, 12, 24, 2, 0, 0, 0, time.UTC),
			start:    "22:00",
			end:      "07:00",
			tz:       "",
			expected: false,
		},
		{
			name:     "same-day window inside",
			now:      time.Date(2026, 12, 24, 13, 15, 0, 0, shanghai),
			start:    "13:00",
			end:      "14:30",
			tz:       "Asia/Shanghai",
			expected: true,
		},
		{
			name:     "same-day window outside",
			now:      time.Date(2026, 12, 24, 14, 30, 0, 0, shanghai),
			start:    "13:00",
			end:      "14:30",
			tz:       "Asia/Shanghai",
			expected: false,
		},
		{
			name:     "equal start and end disabled",
			now:      time.Date(2026, 12, 24, 22, 0, 0, 0, shanghai),
			start:    "22:00",
			end:      "22:00",
			tz:       "Asia/Shanghai",
			expected: false,
		},
		{
			name:     "empty or invalid format returns false",
			now:      time.Date(2026, 12, 24, 23, 0, 0, 0, shanghai),
			start:    "",
			end:      "07:00",
			tz:       "Asia/Shanghai",
			expected: false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := IsWithinQuietHours(tc.now, tc.start, tc.end, tc.tz)
			if got != tc.expected {
				t.Fatalf("IsWithinQuietHours(%v, %q, %q, %q) = %v, want %v", tc.now, tc.start, tc.end, tc.tz, got, tc.expected)
			}
		})
	}
}

func TestNextAvailableAfterQuietHours(t *testing.T) {
	shanghai, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		shanghai = time.FixedZone("CST", 8*3600)
	}

	tests := []struct {
		name       string
		now        time.Time
		start      string
		end        string
		tz         string
		wantActive bool
		wantTime   time.Time
	}{
		{
			name:       "cross-midnight late evening returns next morning in Asia/Shanghai",
			now:        time.Date(2026, 12, 24, 22, 30, 0, 0, shanghai),
			start:      "22:00",
			end:        "07:00",
			tz:         DefaultSchoolTimezone,
			wantActive: true,
			wantTime:   time.Date(2026, 12, 25, 7, 0, 0, 0, shanghai).UTC(),
		},
		{
			name:       "cross-midnight year rollover Dec 31 23:45 returns Jan 1 07:00",
			now:        time.Date(2026, 12, 31, 23, 45, 0, 0, shanghai),
			start:      "22:00",
			end:        "07:00",
			tz:         "",
			wantActive: true,
			wantTime:   time.Date(2027, 1, 1, 7, 0, 0, 0, shanghai).UTC(),
		},
		{
			name:       "cross-midnight early morning returns same morning 07:00",
			now:        time.Date(2026, 12, 25, 6, 15, 0, 0, shanghai),
			start:      "22:00",
			end:        "07:00",
			tz:         DefaultSchoolTimezone,
			wantActive: true,
			wantTime:   time.Date(2026, 12, 25, 7, 0, 0, 0, shanghai).UTC(),
		},
		{
			name:       "UTC timestamp inside cross-midnight window (15:00 UTC = 23:00 CST)",
			now:        time.Date(2026, 12, 24, 15, 0, 0, 0, time.UTC),
			start:      "22:00",
			end:        "07:00",
			tz:         "",
			wantActive: true,
			wantTime:   time.Date(2026, 12, 24, 23, 0, 0, 0, time.UTC), // 2026-12-25 07:00 CST
		},
		{
			name:       "same-day midday quiet window returns same-day end time",
			now:        time.Date(2026, 12, 24, 13, 15, 0, 0, shanghai),
			start:      "13:00",
			end:        "14:30",
			tz:         DefaultSchoolTimezone,
			wantActive: true,
			wantTime:   time.Date(2026, 12, 24, 14, 30, 0, 0, shanghai).UTC(),
		},
		{
			name:       "exact end boundary is outside quiet hours",
			now:        time.Date(2026, 12, 25, 7, 0, 0, 0, shanghai),
			start:      "22:00",
			end:        "07:00",
			tz:         DefaultSchoolTimezone,
			wantActive: false,
		},
		{
			name:       "daytime outside quiet hours returns false",
			now:        time.Date(2026, 12, 25, 10, 0, 0, 0, shanghai),
			start:      "22:00",
			end:        "07:00",
			tz:         DefaultSchoolTimezone,
			wantActive: false,
		},
		{
			name:       "invalid or empty config returns false",
			now:        time.Date(2026, 12, 24, 23, 0, 0, 0, shanghai),
			start:      "",
			end:        "07:00",
			tz:         DefaultSchoolTimezone,
			wantActive: false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			gotTime, gotActive := NextAvailableAfterQuietHours(tc.now, tc.start, tc.end, tc.tz)
			if gotActive != tc.wantActive {
				t.Fatalf("NextAvailableAfterQuietHours active = %v, want %v", gotActive, tc.wantActive)
			}
			if tc.wantActive && !gotTime.Equal(tc.wantTime) {
				t.Fatalf("NextAvailableAfterQuietHours time = %v, want %v", gotTime, tc.wantTime)
			}
		})
	}
}

func TestEvaluateQuietHoursStatus(t *testing.T) {
	shanghai, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		shanghai = time.FixedZone("CST", 8*3600)
	}
	strPtr := func(s string) *string { return &s }

	t.Run("active cross-midnight window populates all 4 fields", func(t *testing.T) {
		now := time.Date(2026, 12, 24, 23, 10, 0, 0, shanghai)
		qs, qe, inQ, next := EvaluateQuietHoursStatus(now, strPtr("22:00"), strPtr("07:00"), DefaultSchoolTimezone)
		if qs == nil || *qs != "22:00" || qe == nil || *qe != "07:00" {
			t.Fatalf("unexpected start/end: %v / %v", qs, qe)
		}
		if !inQ {
			t.Fatalf("expected inQuietHours=true")
		}
		wantISO := FormatISO(time.Date(2026, 12, 25, 7, 0, 0, 0, shanghai).UTC())
		if next == nil || *next != wantISO {
			t.Fatalf("nextAvailableAt = %v, want %q", next, wantISO)
		}
	})

	t.Run("inactive office hours preserves start/end with inQuietHours=false and nextAvailableAt=nil", func(t *testing.T) {
		now := time.Date(2026, 12, 25, 10, 0, 0, 0, shanghai)
		qs, qe, inQ, next := EvaluateQuietHoursStatus(now, strPtr("22:00"), strPtr("07:00"), DefaultSchoolTimezone)
		if qs == nil || *qs != "22:00" || qe == nil || *qe != "07:00" {
			t.Fatalf("unexpected start/end: %v / %v", qs, qe)
		}
		if inQ || next != nil {
			t.Fatalf("expected inQuietHours=false and nextAvailableAt=nil, got inQ=%v next=%v", inQ, next)
		}
	})

	t.Run("nil or invalid config returns all empty", func(t *testing.T) {
		now := time.Date(2026, 12, 24, 23, 10, 0, 0, shanghai)
		qs, qe, inQ, next := EvaluateQuietHoursStatus(now, nil, strPtr("07:00"), DefaultSchoolTimezone)
		if qs != nil || qe != nil || inQ || next != nil {
			t.Fatalf("expected all empty for nil start, got qs=%v qe=%v inQ=%v next=%v", qs, qe, inQ, next)
		}
	})
}
