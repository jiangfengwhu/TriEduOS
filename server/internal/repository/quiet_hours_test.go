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
