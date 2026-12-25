package ai

import (
	"regexp"
	"strings"
)

var (
	reCodeFenceOrInline = regexp.MustCompile("(?s)(```[\\s\\S]*?```|`[^`\\n]+`)")
	reMathCue           = regexp.MustCompile(`[\\^_=+\-*/<>(){}\[\]|]|\\(?:frac|sqrt|sum|int|alpha|beta|gamma|delta|theta|pi|cdot|times|div|le|ge|ne|approx|text|ce)\b`)
	reCurrencyAfter     = regexp.MustCompile(`^\d[\d,]*(?:\.\d+)?(?:\s|$|[.,，。；;!?！？)）\]】])`)
)

// isEscapedDollar reports whether the '$' at index i in s is escaped by an odd number of backslashes.
func isEscapedDollar(s string, i int) bool {
	bs := 0
	for j := i - 1; j >= 0 && s[j] == '\\'; j-- {
		bs++
	}
	return bs%2 == 1
}

// ValidateAndRepairLaTeX inspects Markdown/text outside fenced and inline code blocks for
// unbalanced display (`$$...$$`) and inline (`$...$`) LaTeX delimiters and applies gentle repair:
//   - Unclosed display math `$$` is closed with a trailing `$$` (or escaped if empty).
//   - Unclosed inline `$` on a line is closed with `$` when the trailing fragment contains math cues,
//     or escaped as `\$` when it looks like currency or stray text.
//
// Returns the (possibly repaired) string and true if any repair was applied.
func ValidateAndRepairLaTeX(text string) (string, bool) {
	if text == "" || !strings.Contains(text, "$") {
		return text, false
	}

	// Split text into alternating [non-code, code, non-code, ...] segments.
	matches := reCodeFenceOrInline.FindAllStringIndex(text, -1)
	if len(matches) == 0 {
		return repairLaTeXSegment(text)
	}

	var sb strings.Builder
	sb.Grow(len(text) + 8)
	last := 0
	repaired := false
	for _, m := range matches {
		if m[0] > last {
			seg, ch := repairLaTeXSegment(text[last:m[0]])
			sb.WriteString(seg)
			if ch {
				repaired = true
			}
		}
		sb.WriteString(text[m[0]:m[1]])
		last = m[1]
	}
	if last < len(text) {
		seg, ch := repairLaTeXSegment(text[last:])
		sb.WriteString(seg)
		if ch {
			repaired = true
		}
	}
	return sb.String(), repaired
}

// HasUnbalancedLaTeX reports whether text contains any unbalanced `$` or `$$` delimiters outside code blocks.
func HasUnbalancedLaTeX(text string) bool {
	_, repaired := ValidateAndRepairLaTeX(text)
	return repaired
}

func repairLaTeXSegment(seg string) (string, bool) {
	if !strings.Contains(seg, "$") {
		return seg, false
	}

	// First pass: check display math `$$` pairing across the segment.
	var displayPositions []int
	for i := 0; i < len(seg); i++ {
		if seg[i] == '$' && !isEscapedDollar(seg, i) {
			if i+1 < len(seg) && seg[i+1] == '$' {
				displayPositions = append(displayPositions, i)
				i++ // consume second '$'
			}
		}
	}

	repaired := false
	work := seg
	if len(displayPositions)%2 == 1 {
		lastPos := displayPositions[len(displayPositions)-1]
		after := strings.TrimSpace(work[lastPos+2:])
		if after == "" {
			// Trailing lone `$$` with nothing after it -> escape it
			work = work[:lastPos] + `\$\$` + work[lastPos+2:]
		} else {
			work = strings.TrimRight(work, " \t") + "$$"
		}
		repaired = true
	}

	// Second pass: check inline `$` pairing outside paired `$$...$$` blocks.
	var sb strings.Builder
	sb.Grow(len(work) + 4)

	i := 0
	inDisplay := false
	lineStart := 0
	var nonDisplayBuf strings.Builder

	flushNonDisplay := func() {
		if nonDisplayBuf.Len() == 0 {
			return
		}
		fixed, ch := repairInlineDollarsInText(nonDisplayBuf.String())
		sb.WriteString(fixed)
		if ch {
			repaired = true
		}
		nonDisplayBuf.Reset()
	}

	for i < len(work) {
		if work[i] == '$' && !isEscapedDollar(work, i) && i+1 < len(work) && work[i+1] == '$' {
			if !inDisplay {
				flushNonDisplay()
				inDisplay = true
				sb.WriteString("$$")
			} else {
				inDisplay = false
				sb.WriteString("$$")
			}
			i += 2
			lineStart = i
			continue
		}
		if inDisplay {
			sb.WriteByte(work[i])
		} else {
			nonDisplayBuf.WriteByte(work[i])
		}
		i++
	}
	_ = lineStart
	flushNonDisplay()

	return sb.String(), repaired
}

func repairInlineDollarsInText(text string) (string, bool) {
	if !strings.Contains(text, "$") {
		return text, false
	}
	lines := strings.Split(text, "\n")
	repaired := false
	for idx, line := range lines {
		if !strings.Contains(line, "$") {
			continue
		}
		fixed, ch := repairInlineDollarsInLine(line)
		if ch {
			lines[idx] = fixed
			repaired = true
		}
	}
	if !repaired {
		return text, false
	}
	return strings.Join(lines, "\n"), true
}

func repairInlineDollarsInLine(line string) (string, bool) {
	var positions []int
	for i := 0; i < len(line); i++ {
		if line[i] == '$' && !isEscapedDollar(line, i) {
			positions = append(positions, i)
		}
	}
	if len(positions)%2 == 0 {
		return line, false
	}

	// Odd number of unescaped `$` on this line. Inspect the final unmatched `$`.
	lastPos := positions[len(positions)-1]
	after := line[lastPos+1:]
	trimmedAfter := strings.TrimSpace(after)

	// If nothing follows, or it starts with currency digits without math cues, escape the lone `$`.
	if trimmedAfter == "" || (reCurrencyAfter.MatchString(trimmedAfter) && !reMathCue.MatchString(trimmedAfter)) {
		return line[:lastPos] + `\$` + after, true
	}

	// If the trailing fragment looks like math (contains LaTeX commands or math operators), close it cleanly.
	if reMathCue.MatchString(trimmedAfter) {
		return strings.TrimRight(line, " \t") + "$", true
	}

	// Otherwise escape the stray `$` so KaTeX/remark-math doesn't swallow subsequent prose.
	return line[:lastPos] + `\$` + after, true
}

func repairLaTeXSlice(items []string) []string {
	if len(items) == 0 {
		return items
	}
	out := make([]string, len(items))
	for i, s := range items {
		fixed, _ := ValidateAndRepairLaTeX(s)
		out[i] = fixed
	}
	return out
}
