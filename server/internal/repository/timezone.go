package repository

import (
	"regexp"
	"strings"
	"time"
)

const DefaultTimezone = "Asia/Shanghai"

var validIANATimezonePattern = regexp.MustCompile(`^[A-Za-z0-9_./+-]{1,64}$`)

// ResolveTimezone validates an IANA timezone string and returns a safe canonical name
// plus its *time.Location. Empty, "Local", malformed, or unknown values safely fall back
// to Asia/Shanghai (UTC+8) to avoid SQL or runtime errors.
func ResolveTimezone(raw string) (string, *time.Location) {
	candidate := strings.TrimSpace(raw)
	if candidate != "" &&
		!strings.EqualFold(candidate, "local") &&
		validIANATimezonePattern.MatchString(candidate) {
		if loc, err := time.LoadLocation(candidate); err == nil && loc != nil {
			return candidate, loc
		}
	}
	if loc, err := time.LoadLocation(DefaultTimezone); err == nil && loc != nil {
		return DefaultTimezone, loc
	}
	return DefaultTimezone, time.FixedZone(DefaultTimezone, 8*3600)
}
