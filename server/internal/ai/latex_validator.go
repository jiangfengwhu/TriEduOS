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

// LaTeXBlock represents a parsed LaTeX math block outside Markdown code spans/fences.
type LaTeXBlock struct {
	Delimiter string
	Body      string
}

// LaTeXDelimiterIssue describes an unbalanced or unmatched math delimiter outside code blocks.
type LaTeXDelimiterIssue struct {
	Rule    string
	Message string
	Detail  string
}

// SplitMarkdownNonCodeSegments splits text into alternating segments, marking whether each
// segment is inside a fenced code block (```...```) or inline code span (`...`).
type MarkdownSegment struct {
	Text   string
	IsCode bool
}

// SplitMarkdownSegments splits text into non-code and code segments while preserving exact text.
func SplitMarkdownSegments(text string) []MarkdownSegment {
	if text == "" {
		return nil
	}
	matches := reCodeFenceOrInline.FindAllStringIndex(text, -1)
	if len(matches) == 0 {
		return []MarkdownSegment{{Text: text, IsCode: false}}
	}
	out := make([]MarkdownSegment, 0, len(matches)*2+1)
	last := 0
	for _, m := range matches {
		if m[0] > last {
			out = append(out, MarkdownSegment{Text: text[last:m[0]], IsCode: false})
		}
		out = append(out, MarkdownSegment{Text: text[m[0]:m[1]], IsCode: true})
		last = m[1]
	}
	if last < len(text) {
		out = append(out, MarkdownSegment{Text: text[last:], IsCode: false})
	}
	return out
}

// ExtractLaTeXBlocks extracts all math blocks ($...$, $$...$$, \(...\), \[...\]) outside
// Markdown fenced and inline code blocks, returning both extracted blocks and delimiter issues.
// Currency patterns such as "$50" (without a matching closing '$' on the same line) are ignored
// as non-math prose rather than triggering false-positive unclosed delimiter errors.
func ExtractLaTeXBlocks(text string) ([]LaTeXBlock, []LaTeXDelimiterIssue) {
	if text == "" {
		return nil, nil
	}
	var blocks []LaTeXBlock
	var issues []LaTeXDelimiterIssue

	for _, seg := range SplitMarkdownSegments(text) {
		if seg.IsCode {
			continue
		}
		segBlocks, segIssues := extractLaTeXBlocksFromSegment(seg.Text)
		blocks = append(blocks, segBlocks...)
		issues = append(issues, segIssues...)
	}
	return blocks, issues
}

func extractLaTeXBlocksFromSegment(text string) ([]LaTeXBlock, []LaTeXDelimiterIssue) {
	var blocks []LaTeXBlock
	var issues []LaTeXDelimiterIssue

	n := len(text)
	i := 0
	for i < n {
		if text[i] == '\\' && i+1 < n {
			next := text[i+1]
			if next == '(' || next == '[' {
				openDelim := text[i : i+2]
				closeDelim := `\)`
				if next == '[' {
					closeDelim = `\]`
				}
				endIdx := findClosingBracketLaTeX(text, i+2, closeDelim)
				if endIdx < 0 {
					issues = append(issues, LaTeXDelimiterIssue{
						Rule:    "latex_unclosed_delimiter",
						Message: "未闭合的 LaTeX 定界符 " + openDelim,
						Detail:  latexSnippetAround(text, i),
					})
					return blocks, issues
				}
				blocks = append(blocks, LaTeXBlock{
					Delimiter: openDelim + "..." + closeDelim,
					Body:      text[i+2 : endIdx],
				})
				i = endIdx + 2
				continue
			}
			if next == ')' || next == ']' {
				issues = append(issues, LaTeXDelimiterIssue{
					Rule:    "latex_unmatched_closing_delimiter",
					Message: "检测到未配对的闭合定界符 \\" + string(next),
					Detail:  latexSnippetAround(text, i),
				})
				i += 2
				continue
			}
			i += 2
			continue
		}

		if text[i] == '$' {
			if i+1 < n && text[i+1] == '$' {
				endIdx := findClosingDollarLaTeX(text, i+2, true)
				if endIdx < 0 {
					issues = append(issues, LaTeXDelimiterIssue{
						Rule:    "latex_unclosed_delimiter",
						Message: "未闭合的块级 LaTeX 定界符 $$",
						Detail:  latexSnippetAround(text, i),
					})
					return blocks, issues
				}
				blocks = append(blocks, LaTeXBlock{
					Delimiter: "$$...$$",
					Body:      text[i+2 : endIdx],
				})
				i = endIdx + 2
				continue
			}

			endIdx := findClosingDollarLaTeX(text, i+1, false)
			if endIdx < 0 {
				// Ignore standalone currency amounts like "$50" or "$1,200.50" with no math cues.
				after := strings.TrimSpace(text[i+1:])
				if nl := strings.IndexByte(after, '\n'); nl >= 0 {
					after = strings.TrimSpace(after[:nl])
				}
				if reCurrencyAfter.MatchString(after) && !reMathCue.MatchString(after) {
					i++
					continue
				}
				issues = append(issues, LaTeXDelimiterIssue{
					Rule:    "latex_unclosed_delimiter",
					Message: "未闭合的行内 LaTeX 定界符 $",
					Detail:  latexSnippetAround(text, i),
				})
				return blocks, issues
			}
			blocks = append(blocks, LaTeXBlock{
				Delimiter: "$...$",
				Body:      text[i+1 : endIdx],
			})
			i = endIdx + 1
			continue
		}

		i++
	}

	return blocks, issues
}

func findClosingBracketLaTeX(text string, start int, closeDelim string) int {
	n := len(text)
	for i := start; i < n-1; i++ {
		if text[i] == '\\' {
			if text[i:i+2] == closeDelim {
				return i
			}
			if text[i+1] == '\\' {
				i++
			}
		}
	}
	return -1
}

func findClosingDollarLaTeX(text string, start int, double bool) int {
	n := len(text)
	for i := start; i < n; i++ {
		if text[i] == '\\' {
			i++
			continue
		}
		if text[i] == '$' {
			if double {
				if i+1 < n && text[i+1] == '$' {
					return i
				}
				continue
			}
			if i+1 < n && text[i+1] == '$' {
				return -1
			}
			return i
		}
	}
	return -1
}

func latexSnippetAround(s string, pos int) string {
	start := max(pos-16, 0)
	end := min(pos+32, len(s))
	return strings.TrimSpace(s[start:end])
}

// isEscapedDollar reports whether the '$' at index i in s is escaped by an odd number of backslashes.
func isEscapedDollar(s string, i int) bool {
	bs := 0
	for j := i - 1; j >= 0 && s[j] == '\\'; j-- {
		bs++
	}
	return bs%2 == 1
}

// ValidateAndRepairLaTeX inspects Markdown/text outside fenced and inline code blocks for
// unbalanced display (`$$...$$`, `\[...\]`) and inline (`$...$`, `\(...\)`) LaTeX delimiters
// and applies gentle repair:
//   - Unclosed display math `$$` or `\[` is closed with trailing `$$` / `\]` (or escaped if empty).
//   - Unclosed inline `$` or `\(` on a line is closed when the trailing fragment contains math cues,
//     or escaped when it looks like currency or stray text.
//
// Returns the (possibly repaired) string and true if any repair was applied.
func ValidateAndRepairLaTeX(text string) (string, bool) {
	if text == "" {
		return text, false
	}
	hasMathDelim := strings.Contains(text, "$") ||
		strings.Contains(text, `\(`) ||
		strings.Contains(text, `\)`) ||
		strings.Contains(text, `\[`) ||
		strings.Contains(text, `\]`)
	if !hasMathDelim {
		return text, false
	}

	segments := SplitMarkdownSegments(text)
	if len(segments) == 1 && !segments[0].IsCode {
		return repairLaTeXSegment(text)
	}

	var sb strings.Builder
	sb.Grow(len(text) + 8)
	repaired := false
	for _, seg := range segments {
		if seg.IsCode {
			sb.WriteString(seg.Text)
			continue
		}
		fixed, ch := repairLaTeXSegment(seg.Text)
		sb.WriteString(fixed)
		if ch {
			repaired = true
		}
	}
	return sb.String(), repaired
}

// HasUnbalancedLaTeX reports whether text contains any unbalanced `$`, `$$`, `\(...\)`, or `\[...\]`
// delimiters outside code blocks.
func HasUnbalancedLaTeX(text string) bool {
	_, issues := ExtractLaTeXBlocks(text)
	if len(issues) > 0 {
		return true
	}
	_, repaired := ValidateAndRepairLaTeX(text)
	return repaired
}

func repairLaTeXSegment(seg string) (string, bool) {
	repaired := false
	work := seg

	if strings.Contains(work, `\(`) || strings.Contains(work, `\[`) {
		fixed, ch := repairBracketDelimitersInSegment(work)
		if ch {
			work = fixed
			repaired = true
		}
	}

	if !strings.Contains(work, "$") {
		return work, repaired
	}

	// First pass: check display math `$$` pairing across the segment.
	var displayPositions []int
	for i := 0; i < len(work); i++ {
		if work[i] == '$' && !isEscapedDollar(work, i) {
			if i+1 < len(work) && work[i+1] == '$' {
				displayPositions = append(displayPositions, i)
				i++ // consume second '$'
			}
		}
	}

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

func repairBracketDelimitersInSegment(seg string) (string, bool) {
	repaired := false
	work := seg
	for _, pair := range [][2]string{{`\[`, `\]`}, {`\(`, `\)`}} {
		openDelim, closeDelim := pair[0], pair[1]
		i := 0
		for i < len(work)-1 {
			if work[i] == '\\' && work[i:i+2] == openDelim {
				endIdx := findClosingBracketLaTeX(work, i+2, closeDelim)
				if endIdx < 0 {
					after := strings.TrimSpace(work[i+2:])
					if after == "" {
						work = work[:i] + work[i+2:]
					} else {
						work = strings.TrimRight(work, " \t") + closeDelim
					}
					repaired = true
					break
				}
				i = endIdx + 2
				continue
			}
			i++
		}
	}
	return work, repaired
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
