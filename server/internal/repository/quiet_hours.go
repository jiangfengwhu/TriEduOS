package repository

import (
	"strconv"
	"strings"
	"time"
)

const DefaultSchoolTimezone = "Asia/Shanghai"

// parseHHMM parses an "HH:MM" string into minutes since midnight [0, 1439].
func parseHHMM(raw string) (int, bool) {
	trimmed := strings.TrimSpace(raw)
	parts := strings.Split(trimmed, ":")
	if len(parts) != 2 {
		return 0, false
	}
	h, err1 := strconv.Atoi(parts[0])
	m, err2 := strconv.Atoi(parts[1])
	if err1 != nil || err2 != nil || h < 0 || h > 23 || m < 0 || m > 59 {
		return 0, false
	}
	return h*60 + m, true
}

// IsWithinQuietHours evaluates whether `now` falls inside the configured [startHHMM, endHHMM)
// quiet hours window in the specified IANA timezone (defaulting to Asia/Shanghai).
// Properly handles both same-day windows (e.g. 13:00-14:30) and cross-midnight windows
// (e.g. 22:00-07:00).
func IsWithinQuietHours(now time.Time, startHHMM, endHHMM, tzName string) bool {
	startMin, okStart := parseHHMM(startHHMM)
	endMin, okEnd := parseHHMM(endHHMM)
	if !okStart || !okEnd || startMin == endMin {
		return false
	}

	tz := strings.TrimSpace(tzName)
	if tz == "" {
		tz = DefaultSchoolTimezone
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		loc, err = time.LoadLocation(DefaultSchoolTimezone)
		if err != nil {
			loc = time.FixedZone("CST", 8*3600)
		}
	}

	localNow := now.In(loc)
	curMin := localNow.Hour()*60 + localNow.Minute()

	if startMin < endMin {
		// Same-day window, e.g. 13:00 -> 14:30
		return curMin >= startMin && curMin < endMin
	}
	// Cross-midnight window, e.g. 22:00 -> 07:00
	return curMin >= startMin || curMin < endMin
}
