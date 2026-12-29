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

func loadSchoolLocation(tzName string) *time.Location {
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
	return loc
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

	loc := loadSchoolLocation(tzName)
	localNow := now.In(loc)
	curMin := localNow.Hour()*60 + localNow.Minute()

	if startMin < endMin {
		// Same-day window, e.g. 13:00 -> 14:30
		return curMin >= startMin && curMin < endMin
	}
	// Cross-midnight window, e.g. 22:00 -> 07:00
	return curMin >= startMin || curMin < endMin
}

// NextAvailableAfterQuietHours computes the UTC timestamp of the next office-hours start
// (the end of the active quiet hours window) when `now` falls within [startHHMM, endHHMM)
// in the specified IANA timezone (defaulting to Asia/Shanghai).
// Returns (zeroTime, false) when quiet hours are not configured, invalid, or `now` is outside quiet hours.
func NextAvailableAfterQuietHours(now time.Time, startHHMM, endHHMM, tzName string) (time.Time, bool) {
	if !IsWithinQuietHours(now, startHHMM, endHHMM, tzName) {
		return time.Time{}, false
	}
	startMin, okStart := parseHHMM(startHHMM)
	endMin, okEnd := parseHHMM(endHHMM)
	if !okStart || !okEnd || startMin == endMin {
		return time.Time{}, false
	}

	loc := loadSchoolLocation(tzName)
	localNow := now.In(loc)
	curMin := localNow.Hour()*60 + localNow.Minute()
	endHour := endMin / 60
	endMinute := endMin % 60

	dayOffset := 0
	if startMin > endMin && curMin >= startMin {
		// Cross-midnight window before midnight (e.g. 22:30 in 22:00-07:00): ends tomorrow.
		dayOffset = 1
	}

	nextLocal := time.Date(
		localNow.Year(),
		localNow.Month(),
		localNow.Day()+dayOffset,
		endHour,
		endMinute,
		0,
		0,
		loc,
	)
	return nextLocal.UTC(), true
}

// EvaluateQuietHoursStatus normalizes a teacher's quiet hours configuration and computes
// whether `now` is currently inside quiet hours and the ISO-8601 next available office time.
func EvaluateQuietHoursStatus(
	now time.Time,
	startHHMM, endHHMM *string,
	tzName string,
) (quietStart *string, quietEnd *string, inQuietHours bool, nextAvailableAt *string) {
	if startHHMM == nil || endHHMM == nil {
		return nil, nil, false, nil
	}
	s := strings.TrimSpace(*startHHMM)
	e := strings.TrimSpace(*endHHMM)
	startMin, okStart := parseHHMM(s)
	endMin, okEnd := parseHHMM(e)
	if !okStart || !okEnd || startMin == endMin {
		return nil, nil, false, nil
	}
	quietStart = &s
	quietEnd = &e
	if nextAt, active := NextAvailableAfterQuietHours(now, s, e, tzName); active {
		iso := FormatISO(nextAt)
		return quietStart, quietEnd, true, &iso
	}
	return quietStart, quietEnd, false, nil
}
