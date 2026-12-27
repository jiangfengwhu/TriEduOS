package agent

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultWorkflowTimezone    = "Asia/Shanghai"
	DefaultMinWorkflowInterval = 15 * time.Minute
	maxCronSearchYears         = 4
	maxCronIntervalSamples     = 128
)

// CronSchedule represents a parsed standard 5-field cron expression:
// minute (0-59), hour (0-23), day-of-month (1-31), month (1-12), day-of-week (0-6, Sun=0 or 7).
type CronSchedule struct {
	expr    string
	minutes [60]bool
	hours   [24]bool
	doms    [32]bool // 1..31
	months  [13]bool // 1..12
	dows    [7]bool  // 0..6 (Sunday=0)
	domWild bool
	dowWild bool
}

// ParseCron parses a standard 5-field cron expression.
func ParseCron(expr string) (*CronSchedule, error) {
	trimmed := strings.TrimSpace(expr)
	fields := strings.Fields(trimmed)
	if len(fields) != 5 {
		return nil, fmt.Errorf("invalid cron expression %q: expected 5 fields (minute hour dom month dow)", expr)
	}

	s := &CronSchedule{expr: strings.Join(fields, " ")}

	minVals, _, err := parseCronField(fields[0], 0, 59, false)
	if err != nil {
		return nil, fmt.Errorf("invalid cron minute field %q: %w", fields[0], err)
	}
	for _, v := range minVals {
		s.minutes[v] = true
	}

	hourVals, _, err := parseCronField(fields[1], 0, 23, false)
	if err != nil {
		return nil, fmt.Errorf("invalid cron hour field %q: %w", fields[1], err)
	}
	for _, v := range hourVals {
		s.hours[v] = true
	}

	domVals, domWild, err := parseCronField(fields[2], 1, 31, false)
	if err != nil {
		return nil, fmt.Errorf("invalid cron day-of-month field %q: %w", fields[2], err)
	}
	s.domWild = domWild
	for _, v := range domVals {
		s.doms[v] = true
	}

	monthVals, _, err := parseCronField(fields[3], 1, 12, false)
	if err != nil {
		return nil, fmt.Errorf("invalid cron month field %q: %w", fields[3], err)
	}
	for _, v := range monthVals {
		s.months[v] = true
	}

	dowVals, dowWild, err := parseCronField(fields[4], 0, 7, true)
	if err != nil {
		return nil, fmt.Errorf("invalid cron day-of-week field %q: %w", fields[4], err)
	}
	s.dowWild = dowWild
	for _, v := range dowVals {
		s.dows[v%7] = true
	}

	return s, nil
}

// NormalizeCronExpr validates and normalizes whitespace in a 5-field cron expression.
func NormalizeCronExpr(expr string) (string, *CronSchedule, error) {
	sched, err := ParseCron(expr)
	if err != nil {
		return "", nil, err
	}
	return sched.expr, sched, nil
}

// ResolveWorkflowLocation loads an IANA timezone name, defaulting to Asia/Shanghai when empty.
func ResolveWorkflowLocation(tz string) (string, *time.Location, error) {
	name := strings.TrimSpace(tz)
	if name == "" {
		name = DefaultWorkflowTimezone
	}
	loc, err := time.LoadLocation(name)
	if err != nil {
		return "", nil, fmt.Errorf("invalid timezone %q: %w", name, err)
	}
	return name, loc, nil
}

// Next returns the earliest time strictly after `after` that matches the cron schedule
// in the given location (returned in UTC for consistent TIMESTAMPTZ persistence).
func (s *CronSchedule) Next(after time.Time, loc *time.Location) (time.Time, error) {
	if s == nil {
		return time.Time{}, fmt.Errorf("cron schedule is nil")
	}
	if loc == nil {
		loc = time.UTC
	}

	// Start from the next whole minute strictly after `after`.
	t := after.In(loc).Truncate(time.Minute).Add(time.Minute)
	limitYear := t.Year() + maxCronSearchYears

	for t.Year() <= limitYear {
		if !s.months[int(t.Month())] {
			// Advance to the 1st day 00:00 of the next month.
			t = time.Date(t.Year(), t.Month()+1, 1, 0, 0, 0, 0, loc)
			continue
		}

		if !s.matchesDay(t) {
			// Advance to 00:00 of the next day.
			t = time.Date(t.Year(), t.Month(), t.Day()+1, 0, 0, 0, 0, loc)
			continue
		}

		if !s.hours[t.Hour()] {
			// Advance to the start of the next hour.
			t = t.Truncate(time.Hour).Add(time.Hour)
			continue
		}

		if !s.minutes[t.Minute()] {
			t = t.Add(time.Minute)
			continue
		}

		return t.UTC(), nil
	}

	return time.Time{}, fmt.Errorf("cron expression %q has no matching execution time within %d years", s.expr, maxCronSearchYears)
}

// MinInterval computes the minimum duration between consecutive execution times
// of this cron schedule starting from `from` in `loc`. It inspects intra-hour minute gaps
// as well as up to maxCronIntervalSamples consecutive occurrences (covering cross-hour
// and cross-day wrap-arounds).
func (s *CronSchedule) MinInterval(from time.Time, loc *time.Location) (time.Duration, error) {
	if s == nil {
		return 0, fmt.Errorf("cron schedule is nil")
	}
	if loc == nil {
		loc = time.UTC
	}

	var minGap time.Duration
	// Fast check: intra-hour gaps between set minutes.
	prevMin := -1
	for m := range 60 {
		if s.minutes[m] {
			if prevMin >= 0 {
				gap := time.Duration(m-prevMin) * time.Minute
				if minGap == 0 || gap < minGap {
					minGap = gap
				}
			}
			prevMin = m
		}
	}

	first, err := s.Next(from, loc)
	if err != nil {
		return 0, err
	}
	prev := first
	for range maxCronIntervalSamples {
		next, err := s.Next(prev, loc)
		if err != nil {
			break
		}
		gap := next.Sub(prev)
		if gap > 0 && (minGap == 0 || gap < minGap) {
			minGap = gap
		}
		if minGap == time.Minute {
			return minGap, nil
		}
		if next.Sub(first) > 366*24*time.Hour {
			break
		}
		prev = next
	}
	return minGap, nil
}

// ValidateMinInterval returns an error if consecutive triggers of the cron schedule
// occur more frequently than minInterval.
func (s *CronSchedule) ValidateMinInterval(minInterval time.Duration, from time.Time, loc *time.Location) error {
	if minInterval <= 0 {
		minInterval = DefaultMinWorkflowInterval
	}
	gap, err := s.MinInterval(from, loc)
	if err != nil {
		return err
	}
	if gap > 0 && gap < minInterval {
		mins := int(minInterval / time.Minute)
		if mins <= 0 {
			mins = 1
		}
		return fmt.Errorf("cron interval %s is shorter than minimum allowed interval %dm", gap, mins)
	}
	return nil
}

func (s *CronSchedule) matchesDay(t time.Time) bool {
	domMatch := s.doms[t.Day()]
	dowMatch := s.dows[int(t.Weekday())]

	// Standard Vixie cron semantics: if both DOM and DOW are restricted, either matching qualifies.
	if !s.domWild && !s.dowWild {
		return domMatch || dowMatch
	}
	return domMatch && dowMatch
}

func parseCronField(field string, minVal, maxVal int, isDOW bool) ([]int, bool, error) {
	if field == "" {
		return nil, false, fmt.Errorf("empty field")
	}
	isWild := field == "*"
	seen := make(map[int]struct{})
	var out []int

	parts := strings.Split(field, ",")
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			return nil, false, fmt.Errorf("empty list element")
		}

		step := 1
		rangePart := part
		if strings.Contains(part, "/") {
			pieces := strings.Split(part, "/")
			if len(pieces) != 2 || pieces[0] == "" || pieces[1] == "" {
				return nil, false, fmt.Errorf("malformed step %q", part)
			}
			parsedStep, err := strconv.Atoi(pieces[1])
			if err != nil || parsedStep <= 0 {
				return nil, false, fmt.Errorf("invalid step %q", pieces[1])
			}
			step = parsedStep
			rangePart = pieces[0]
		}

		var start, end int
		switch {
		case rangePart == "*":
			start = minVal
			end = maxVal
			if isDOW {
				end = 6 // wildcard for DOW covers 0..6
			}
		case strings.Contains(rangePart, "-"):
			bounds := strings.Split(rangePart, "-")
			if len(bounds) != 2 || bounds[0] == "" || bounds[1] == "" {
				return nil, false, fmt.Errorf("malformed range %q", rangePart)
			}
			sVal, err1 := strconv.Atoi(bounds[0])
			eVal, err2 := strconv.Atoi(bounds[1])
			if err1 != nil || err2 != nil {
				return nil, false, fmt.Errorf("non-numeric range %q", rangePart)
			}
			if sVal < minVal || sVal > maxVal || eVal < minVal || eVal > maxVal || sVal > eVal {
				return nil, false, fmt.Errorf("range %q out of bounds [%d,%d]", rangePart, minVal, maxVal)
			}
			start = sVal
			end = eVal
		default:
			val, err := strconv.Atoi(rangePart)
			if err != nil {
				return nil, false, fmt.Errorf("non-numeric value %q", rangePart)
			}
			if val < minVal || val > maxVal {
				return nil, false, fmt.Errorf("value %d out of bounds [%d,%d]", val, minVal, maxVal)
			}
			if strings.Contains(part, "/") {
				start = val
				end = maxVal
				if isDOW {
					end = 6
				}
			} else {
				start = val
				end = val
			}
		}

		for v := start; v <= end; v += step {
			norm := v
			if isDOW && norm == 7 {
				norm = 0
			}
			if _, ok := seen[norm]; !ok {
				seen[norm] = struct{}{}
				out = append(out, norm)
			}
		}
	}

	if len(out) == 0 {
		return nil, false, fmt.Errorf("no valid values in field %q", field)
	}
	return out, isWild, nil
}
