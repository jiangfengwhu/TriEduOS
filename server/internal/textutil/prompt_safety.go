package textutil

import (
	"fmt"
	"regexp"
	"strings"
	"unicode"
)

// predictablePromptPrefixes lists internal guardrail/context prefixes that
// untrusted user text must never be allowed to spoof.
var predictablePromptPrefixes = []string{
	"[TriEduOS K12 Role Guardrail]",
	"[TriEduOS 实时工作台上下文]",
	"[Workspace Context]",
	"[TriEduOS 个性化教学指令]",
	"[TriEduOS Custom Instructions]",
}

// reUntrustedDelimiterTag matches <untrusted_...> and </untrusted_...> tags,
// including optional internal whitespace and hyphens in tag names.
var reUntrustedDelimiterTag = regexp.MustCompile(`(?i)<\s*/?\s*untrusted_[a-z0-9_\-]+\s*>`)

// SanitizeControlChars strips Unicode control characters (including ASCII
// control chars, 0x7F DEL, and C1 control chars U+0080-U+009F) except newline
// and tab, then trims leading and trailing whitespace.
func SanitizeControlChars(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		if r == '\n' || r == '\t' || !unicode.IsControl(r) {
			b.WriteRune(r)
		}
	}
	return strings.TrimSpace(b.String())
}

// ContainsPredictablePrefix reports whether raw contains any reserved internal
// guardrail or context prefix.
func ContainsPredictablePrefix(raw string) bool {
	for _, prefix := range predictablePromptPrefixes {
		if strings.Contains(raw, prefix) {
			return true
		}
	}
	return false
}

// NeutralizePredictablePrefixes replaces all reserved internal guardrail and
// context prefixes with a benign placeholder so untrusted input cannot spoof
// server-authored prompt markers.
func NeutralizePredictablePrefixes(raw string) string {
	cleaned := raw
	for _, prefix := range predictablePromptPrefixes {
		if strings.Contains(cleaned, prefix) {
			cleaned = strings.ReplaceAll(cleaned, prefix, "[user-text]")
		}
	}
	return cleaned
}

// HasUntrustedDelimiterTag reports whether raw contains an embedded
// <untrusted_*> or </untrusted_*> delimiter tag.
func HasUntrustedDelimiterTag(raw string) bool {
	return reUntrustedDelimiterTag.MatchString(raw)
}

// EscapeUntrustedDelimiterTags neutralizes embedded <untrusted_*> and
// </untrusted_*> tags so untrusted input cannot break out of prompt delimiters.
func EscapeUntrustedDelimiterTags(raw string) string {
	return reUntrustedDelimiterTag.ReplaceAllString(raw, "[escaped-tag]")
}

// WrapUntrustedData cleans control characters, neutralizes predictable prefixes,
// escapes embedded delimiter tags, truncates to maxRunes (when maxRunes > 0),
// and wraps the result in explicit <untrusted_tag> delimiters.
func WrapUntrustedData(tag, raw string, maxRunes int) string {
	cleanTag := strings.TrimSpace(strings.ToLower(tag))
	if cleanTag == "" {
		cleanTag = "data"
	}
	cleaned := SanitizeControlChars(raw)
	cleaned = NeutralizePredictablePrefixes(cleaned)
	cleaned = EscapeUntrustedDelimiterTags(cleaned)
	cleaned = TruncateRunesNoLimit(cleaned, maxRunes)
	return fmt.Sprintf("<untrusted_%s>\n%s\n</untrusted_%s>", cleanTag, cleaned, cleanTag)
}
