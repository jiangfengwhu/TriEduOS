package ai

import (
	"errors"
	"fmt"
	"strings"
)

const (
	defaultFallbackMaxContextTokens = 32768
	defaultMaxToolOutputRunes       = 12000
	minPromptBudgetTokens           = 256
)

// IsContextLengthExceededError reports whether err represents an upstream context-window
// or maximum-token-length overflow error across OpenAI, Anthropic, Gemini, and compatible APIs.
func IsContextLengthExceededError(err error) bool {
	if err == nil {
		return false
	}
	var httpErr *UpstreamHTTPError
	if errors.As(err, &httpErr) {
		if httpErr.StatusCode == 413 {
			return true
		}
	}
	lower := strings.ToLower(err.Error())
	patterns := []string{
		"context_length_exceeded",
		"maximum context length",
		"context window",
		"prompt is too long",
		"input is too long",
		"exceeds the maximum number of tokens",
		"token count exceeds",
		"too many tokens",
		"max_tokens_exceeded",
		"request too large",
		"reduce the length of the messages",
	}
	for _, p := range patterns {
		if strings.Contains(lower, p) {
			return true
		}
	}
	return false
}

// TruncateToolOutput trims an oversized tool result while preserving both head and tail context,
// appending an explicit truncation marker so the model knows content was elided.
func TruncateToolOutput(output string, maxRunes int) string {
	if maxRunes <= 0 {
		maxRunes = defaultMaxToolOutputRunes
	}
	runes := []rune(output)
	if len(runes) <= maxRunes {
		return output
	}
	if maxRunes < 80 {
		return string(runes[:maxRunes])
	}
	headLen := (maxRunes * 2) / 3
	tailLen := maxRunes - headLen
	if tailLen < 20 {
		tailLen = 20
		headLen = maxRunes - tailLen
	}
	elided := len(runes) - headLen - tailLen
	return fmt.Sprintf("%s\n...[tool output truncated: %d chars omitted]...\n%s",
		string(runes[:headLen]),
		elided,
		string(runes[len(runes)-tailLen:]),
	)
}

func truncateMessageTextHeadTail(text string, maxTokens int) string {
	if maxTokens <= 0 {
		return ""
	}
	if EstimateTokens(text) <= maxTokens {
		return text
	}
	maxRunes := int(float64(maxTokens) * 3.0)
	if maxRunes < 60 {
		maxRunes = 60
	}
	runes := []rune(text)
	if len(runes) <= maxRunes {
		return text
	}
	headLen := (maxRunes * 2) / 3
	tailLen := maxRunes - headLen
	elided := len(runes) - headLen - tailLen
	return fmt.Sprintf("%s\n...[truncated %d chars to fit context window]...\n%s",
		string(runes[:headLen]),
		elided,
		string(runes[len(runes)-tailLen:]),
	)
}

func estimateSingleMessageTokens(m Message) int {
	tokens := EstimateTokens(m.Content) + 4
	if len(m.ToolCalls) > 0 {
		tokens += EstimatePromptTokens([]Message{{ToolCalls: m.ToolCalls}})
	}
	if m.ImageDataURL != "" {
		// Reserve a modest fixed token estimate for an attached image rather than counting raw base64 chars.
		tokens += 512
	}
	return tokens
}

// groupAtomicHistoryUnits partitions non-system history messages into indivisible units so that
// an assistant message with tool_calls is always grouped with its immediately following tool
// response messages. Orphan leading tool messages are dropped to keep upstream protocol valid.
func groupAtomicHistoryUnits(history []Message) [][]Message {
	var units [][]Message
	i := 0
	for i < len(history) {
		m := history[i]
		if m.Role == "tool" {
			// Skip orphan tool messages that have no preceding assistant tool_calls message.
			i++
			continue
		}
		if m.Role == "assistant" && len(m.ToolCalls) > 0 {
			unit := []Message{m}
			j := i + 1
			for j < len(history) && history[j].Role == "tool" {
				unit = append(unit, history[j])
				j++
			}
			units = append(units, unit)
			i = j
			continue
		}
		units = append(units, []Message{m})
		i++
	}
	return units
}

func estimateUnitTokens(unit []Message) int {
	total := 0
	for _, m := range unit {
		total += estimateSingleMessageTokens(m)
	}
	return total
}

// TrimMessagesToBudget trims conversation messages to fit within maxContextTokens while:
//  1. Always preserving all system messages (including role guardrails and workspace context).
//  2. Always preserving the latest user message (truncating head+tail only if it alone exceeds budget).
//  3. Walking older history in reverse chronological order and keeping/dropping assistant(toolCalls)+tool
//     groups atomically so upstream tool-calling invariants are never violated.
//
// When aggressive is true (used for automatic retry after context_length_exceeded), the effective
// prompt budget is halved and history is capped to the most recent turns.
func TrimMessagesToBudget(messages []Message, maxContextTokens, maxOutputTokens int, aggressive bool) ([]Message, bool) {
	if len(messages) == 0 {
		return messages, false
	}
	if maxContextTokens <= 0 {
		maxContextTokens = defaultFallbackMaxContextTokens
	}

	outputReserve := maxOutputTokens
	if outputReserve <= 0 {
		outputReserve = maxContextTokens / 4
		if outputReserve > 4096 {
			outputReserve = 4096
		}
	}
	if outputReserve > maxContextTokens/2 {
		outputReserve = maxContextTokens / 2
	}
	safetyMargin := maxContextTokens / 10
	if safetyMargin < 512 && maxContextTokens > 2048 {
		safetyMargin = 512
	}
	budget := maxContextTokens - outputReserve - safetyMargin
	if budget < minPromptBudgetTokens {
		budget = maxContextTokens / 2
		if budget < 64 {
			budget = 64
		}
	}
	if aggressive {
		budget = budget / 2
		if budget < 64 {
			budget = 64
		}
	}

	// Fast path: if already within budget and not aggressive, avoid copying.
	if !aggressive {
		totalEst := 0
		for _, m := range messages {
			totalEst += estimateSingleMessageTokens(m)
		}
		if totalEst <= budget {
			return messages, false
		}
	}

	var sysMsgs []Message
	var nonSys []Message
	for _, m := range messages {
		if m.Role == "system" {
			sysMsgs = append(sysMsgs, m)
		} else {
			nonSys = append(nonSys, m)
		}
	}

	sysTokens := 0
	for _, m := range sysMsgs {
		sysTokens += estimateSingleMessageTokens(m)
	}

	remaining := budget - sysTokens
	if remaining < 64 {
		remaining = 64
	}

	if len(nonSys) == 0 {
		return sysMsgs, false
	}

	units := groupAtomicHistoryUnits(nonSys)
	if len(units) == 0 {
		return sysMsgs, len(nonSys) > 0
	}

	// Identify the last unit containing a user message so we always keep it (and any trailing units after it if they fit).
	lastUserUnitIdx := -1
	for i := len(units) - 1; i >= 0; i-- {
		for _, m := range units[i] {
			if m.Role == "user" {
				lastUserUnitIdx = i
				break
			}
		}
		if lastUserUnitIdx >= 0 {
			break
		}
	}

	// Walk backward from the end, greedily selecting atomic units within budget.
	selected := make([]bool, len(units))
	used := 0
	trimmed := false

	// Always include the latest unit (or latest user unit) first.
	anchorIdx := len(units) - 1
	if lastUserUnitIdx >= 0 {
		anchorIdx = lastUserUnitIdx
	}

	// Try to keep trailing units after anchorIdx (e.g. active tool loop turn) if they fit, plus anchorIdx itself.
	anchorUnit := make([]Message, len(units[anchorIdx]))
	copy(anchorUnit, units[anchorIdx])
	anchorCost := estimateUnitTokens(anchorUnit)
	if anchorCost > remaining && len(anchorUnit) == 1 && anchorUnit[0].Role == "user" {
		anchorUnit[0].Content = truncateMessageTextHeadTail(anchorUnit[0].Content, remaining)
		anchorCost = estimateUnitTokens(anchorUnit)
		trimmed = true
	}
	units[anchorIdx] = anchorUnit
	selected[anchorIdx] = true
	used += anchorCost

	// Include any units after anchorIdx (e.g., ongoing tool execution turns) in chronological order if they fit.
	for i := anchorIdx + 1; i < len(units); i++ {
		cost := estimateUnitTokens(units[i])
		if used+cost <= remaining {
			selected[i] = true
			used += cost
		} else {
			trimmed = true
		}
	}

	// Walk backward before anchorIdx to include recent history within budget.
	maxHistoryUnits := len(units)
	if aggressive {
		maxHistoryUnits = 2
	}
	addedHistory := 0
	for i := anchorIdx - 1; i >= 0; i-- {
		if addedHistory >= maxHistoryUnits {
			trimmed = true
			break
		}
		cost := estimateUnitTokens(units[i])
		if used+cost <= remaining {
			selected[i] = true
			used += cost
			addedHistory++
		} else {
			trimmed = true
			// Stop walking further back to preserve chronological continuity of the kept suffix.
			break
		}
	}

	// Also mark trimmed if any earlier units were skipped.
	for i := 0; i < len(units); i++ {
		if !selected[i] {
			trimmed = true
			break
		}
	}

	out := make([]Message, 0, len(sysMsgs)+len(nonSys))
	out = append(out, sysMsgs...)
	for i, u := range units {
		if selected[i] {
			out = append(out, u...)
		}
	}
	return out, trimmed
}
