package textutil

import "unicode/utf8"

// TruncateRunes truncates s to at most maxRunes Unicode runes.
// If maxRunes <= 0, it returns an empty string.
func TruncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	return string([]rune(s)[:maxRunes])
}

// TruncateRunesNoLimit truncates s to at most maxRunes Unicode runes.
// If maxRunes <= 0, it returns s unchanged (no limit).
func TruncateRunesNoLimit(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return s
	}
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	return string([]rune(s)[:maxRunes])
}

// TruncateRunesWithEllipsis truncates s so the resulting string is at most
// maxRunes Unicode runes, including the trailing "…" ellipsis when truncated.
// If maxRunes <= 0, it returns an empty string. If maxRunes == 1 and s exceeds
// 1 rune, it returns the first rune without an ellipsis.
func TruncateRunesWithEllipsis(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	if maxRunes <= 1 {
		return string(runes[:maxRunes])
	}
	return string(runes[:maxRunes-1]) + "…"
}

// TruncateRunesAppendEllipsis truncates s to maxRunes Unicode runes and appends
// "…" when s exceeds maxRunes (yielding maxRunes+1 runes).
// If maxRunes <= 0, it returns an empty string.
func TruncateRunesAppendEllipsis(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	return string([]rune(s)[:maxRunes]) + "…"
}
