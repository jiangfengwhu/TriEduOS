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
	if httpErr, ok := errors.AsType[*UpstreamHTTPError](err); ok {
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

func formatHeadTailTruncated(runes []rune, keepRunes int) string {
	if keepRunes <= 0 {
		return fmt.Sprintf("\n...[truncated %d chars to fit context window]...\n", len(runes))
	}
	if keepRunes >= len(runes) {
		return string(runes)
	}
	headLen := (keepRunes * 2) / 3
	tailLen := keepRunes - headLen
	elided := len(runes) - headLen - tailLen
	return fmt.Sprintf("%s\n...[truncated %d chars to fit context window]...\n%s",
		string(runes[:headLen]),
		elided,
		string(runes[len(runes)-tailLen:]),
	)
}

func truncatePrefixToTokenBudget(runes []rune, maxTokens int) string {
	lo, hi := 0, len(runes)
	best := 0
	for lo <= hi {
		mid := lo + (hi-lo)/2
		if EstimateTokens(string(runes[:mid])) <= maxTokens {
			best = mid
			lo = mid + 1
		} else {
			hi = mid - 1
		}
	}
	return string(runes[:best])
}

func truncateMessageTextHeadTail(text string, maxTokens int) string {
	if maxTokens <= 0 {
		return ""
	}
	estTotal := EstimateTokens(text)
	if estTotal <= maxTokens {
		return text
	}
	runes := []rune(text)
	if len(runes) == 0 {
		return ""
	}

	// 预扣截断提示标记本身占用的 Token 预算，避免截断后总体仍超出上限。
	markerOverhead := EstimateTokens(fmt.Sprintf("\n...[truncated %d chars to fit context window]...\n", len(runes)))
	contentBudget := maxTokens - markerOverhead
	if contentBudget <= 0 {
		return truncatePrefixToTokenBudget(runes, maxTokens)
	}

	// 按当前文本的实际字符/Token 估算密度计算初始保留长度，不再假设纯英文倍率。
	runesPerToken := float64(len(runes)) / float64(max(estTotal, 1))
	maxRunes := max(int(float64(contentBudget)*runesPerToken), 1)
	if maxRunes >= len(runes) {
		maxRunes = len(runes) - 1
	}

	candidate := formatHeadTailTruncated(runes, maxRunes)
	if EstimateTokens(candidate) <= maxTokens {
		return candidate
	}

	// 若头尾区域的中文/全角密度高于全文均值，二分收缩保留长度直至严格满足 <= maxTokens。
	lo, hi := 0, maxRunes-1
	best := ""
	for lo <= hi {
		mid := lo + (hi-lo)/2
		c := formatHeadTailTruncated(runes, mid)
		if EstimateTokens(c) <= maxTokens {
			best = c
			lo = mid + 1
		} else {
			hi = mid - 1
		}
	}
	if best != "" {
		return best
	}
	return truncatePrefixToTokenBudget(runes, maxTokens)
}

func estimateSingleMessageNonTextTokens(m Message) int {
	tokens := 4
	if len(m.ToolCalls) > 0 {
		tokens += EstimatePromptTokens([]Message{{ToolCalls: m.ToolCalls}})
	}
	tokens += EstimateMessageImageTokens(m)
	return tokens
}

func estimateSingleMessageTokens(m Message) int {
	return EstimateTokens(m.Content) + estimateSingleMessageNonTextTokens(m)
}

func formatToolHeadTailTruncated(runes []rune, keepRunes int) string {
	if keepRunes <= 0 {
		return fmt.Sprintf("\n...[tool output truncated: %d chars omitted to fit context window]...\n", len(runes))
	}
	if keepRunes >= len(runes) {
		return string(runes)
	}
	headLen := (keepRunes * 2) / 3
	tailLen := keepRunes - headLen
	elided := len(runes) - headLen - tailLen
	return fmt.Sprintf("%s\n...[tool output truncated: %d chars omitted to fit context window]...\n%s",
		string(runes[:headLen]),
		elided,
		string(runes[len(runes)-tailLen:]),
	)
}

// truncateToolMessageToTokenBudget trims an oversized tool result preserving head and tail
// with an explicit truncation notice while strictly staying within maxTokens.
func truncateToolMessageToTokenBudget(text string, maxTokens int) string {
	if maxTokens <= 0 {
		return ""
	}
	estTotal := EstimateTokens(text)
	if estTotal <= maxTokens {
		return text
	}
	runes := []rune(text)
	if len(runes) == 0 {
		return ""
	}
	markerOverhead := EstimateTokens(fmt.Sprintf("\n...[tool output truncated: %d chars omitted to fit context window]...\n", len(runes)))
	contentBudget := maxTokens - markerOverhead
	if contentBudget <= 0 {
		return truncateMessageTextHeadTail(text, maxTokens)
	}
	runesPerToken := float64(len(runes)) / float64(max(estTotal, 1))
	maxRunes := max(int(float64(contentBudget)*runesPerToken), 1)
	if maxRunes >= len(runes) {
		maxRunes = len(runes) - 1
	}
	candidate := formatToolHeadTailTruncated(runes, maxRunes)
	if EstimateTokens(candidate) <= maxTokens {
		return candidate
	}
	lo, hi := 0, maxRunes-1
	best := ""
	for lo <= hi {
		mid := lo + (hi-lo)/2
		c := formatToolHeadTailTruncated(runes, mid)
		if EstimateTokens(c) <= maxTokens {
			best = c
			lo = mid + 1
		} else {
			hi = mid - 1
		}
	}
	if best != "" {
		return best
	}
	return truncatePrefixToTokenBudget(runes, maxTokens)
}

// trimSystemMessagesToBudget trims system messages when their aggregate token count exceeds
// maxSysBudget. Supplementary system messages (sysMsgs[1:], e.g. RAG/workspace context) are
// trimmed or dropped first; if the core system prompt (sysMsgs[0]) still exceeds maxSysBudget,
// it is head-tail truncated while deducting its fixed 4-token message overhead.
func trimSystemMessagesToBudget(sysMsgs []Message, maxSysBudget int) ([]Message, int, bool) {
	if len(sysMsgs) == 0 {
		return nil, 0, false
	}
	total := 0
	for _, m := range sysMsgs {
		total += estimateSingleMessageTokens(m)
	}
	if total <= maxSysBudget {
		return sysMsgs, total, false
	}
	if maxSysBudget <= 0 {
		return nil, 0, true
	}

	out := make([]Message, len(sysMsgs))
	copy(out, sysMsgs)

	// 1. Trim or drop supplementary system messages from last to first (preserving core sysMsgs[0]).
	for i := len(out) - 1; i >= 1 && total > maxSysBudget; i-- {
		msgCost := estimateSingleMessageTokens(out[i])
		excess := total - maxSysBudget
		nonText := estimateSingleMessageNonTextTokens(out[i])
		targetMsgTokens := msgCost - excess
		if targetMsgTokens <= nonText+16 {
			// Not enough room for meaningful supplementary content; drop this supplementary system message.
			total -= msgCost
			out = append(out[:i], out[i+1:]...)
			continue
		}
		textBudget := targetMsgTokens - nonText
		out[i].Content = truncateMessageTextHeadTail(out[i].Content, textBudget)
		newCost := estimateSingleMessageTokens(out[i])
		total = total - msgCost + newCost
	}

	// 2. Fallback: if core system message (out[0]) still exceeds maxSysBudget, head-tail truncate it.
	if total > maxSysBudget && len(out) > 0 {
		nonText := estimateSingleMessageNonTextTokens(out[0])
		textBudget := max(maxSysBudget-nonText, 0)
		out[0].Content = truncateMessageTextHeadTail(out[0].Content, textBudget)
		total = estimateSingleMessageTokens(out[0])
	}

	return out, total, true
}

func isAssistantToolUnit(unit []Message) bool {
	return len(unit) >= 2 && unit[0].Role == "assistant" && len(unit[0].ToolCalls) > 0 && unit[1].Role == "tool"
}

// fitAssistantToolUnitToBudget trims tool result contents (head+tail with explicit truncation notice)
// inside an assistant(toolCalls)+tool unit so the unit fits within maxTokens instead of being dropped.
func fitAssistantToolUnitToBudget(unit []Message, maxTokens int) ([]Message, int, bool) {
	cloned := make([]Message, len(unit))
	copy(cloned, unit)

	origCost := estimateUnitTokens(cloned)
	if origCost <= maxTokens {
		return cloned, origCost, false
	}
	if !isAssistantToolUnit(cloned) {
		return cloned, origCost, false
	}

	toolCount := len(cloned) - 1
	toolFixedTotal := 0
	for i := 1; i < len(cloned); i++ {
		toolFixedTotal += estimateSingleMessageNonTextTokens(cloned[i])
	}

	// If assistant leading text itself crowds out tool results, trim assistant.Content while keeping ToolCalls intact.
	assistantNonText := estimateSingleMessageNonTextTokens(cloned[0])
	assistantCost := estimateSingleMessageTokens(cloned[0])
	minToolTextReserve := min(32*toolCount, max(maxTokens-assistantNonText-toolFixedTotal, 0))
	if assistantCost+toolFixedTotal+minToolTextReserve > maxTokens && cloned[0].Content != "" {
		allowedAssistantText := max(maxTokens-assistantNonText-toolFixedTotal-minToolTextReserve, 0)
		cloned[0].Content = truncateMessageTextHeadTail(cloned[0].Content, allowedAssistantText)
		assistantCost = estimateSingleMessageTokens(cloned[0])
	}

	availToolText := max(maxTokens-assistantCost-toolFixedTotal, 0)
	// Distribute availToolText across tool messages, giving shorter messages what they need first
	// so unused share rolls over to oversized tool results.
	remainingText := availToolText
	remainingTools := toolCount
	done := make([]bool, len(cloned))
	for {
		progressed := false
		if remainingTools <= 0 {
			break
		}
		fairShare := remainingText / remainingTools
		for i := 1; i < len(cloned); i++ {
			if done[i] {
				continue
			}
			tCost := EstimateTokens(cloned[i].Content)
			if tCost <= fairShare {
				remainingText -= tCost
				remainingTools--
				done[i] = true
				progressed = true
			}
		}
		if !progressed {
			break
		}
	}

	if remainingTools > 0 {
		perTool := remainingText / remainingTools
		extra := remainingText % remainingTools
		for i := 1; i < len(cloned); i++ {
			if done[i] {
				continue
			}
			share := perTool
			if extra > 0 {
				share++
				extra--
			}
			cloned[i].Content = truncateToolMessageToTokenBudget(cloned[i].Content, share)
		}
	}

	return cloned, estimateUnitTokens(cloned), true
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
//  1. Preserving core system instructions (trimming supplementary system/RAG messages first and
//     head-tail truncating the core system prompt only when system messages alone exceed budget,
//     always reserving minimum budget for the latest user message and latest tool result).
//  2. Always preserving the latest user message (deducting all image vision tokens and fixed
//     framing overhead before head+tail truncating text).
//  3. Preserving the latest assistant(toolCalls)+tool unit by head+tail truncating oversized tool
//     result content with an explicit truncation notice instead of silently dropping it.
//  4. Walking older history in reverse chronological order and keeping/dropping assistant(toolCalls)+tool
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
		outputReserve = min(maxContextTokens/4, 4096)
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
		budget = max(maxContextTokens/2, 64)
	}
	if aggressive {
		budget = max(budget/2, 64)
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

	if len(nonSys) == 0 {
		trimmedSys, _, sysTrimmed := trimSystemMessagesToBudget(sysMsgs, budget)
		return trimmedSys, sysTrimmed
	}

	units := groupAtomicHistoryUnits(nonSys)
	if len(units) == 0 {
		trimmedSys, _, sysTrimmed := trimSystemMessagesToBudget(sysMsgs, budget)
		return trimmedSys, sysTrimmed || len(nonSys) > 0
	}

	// Identify the last unit containing a user message so we always keep it (and any trailing units after it).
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

	anchorIdx := len(units) - 1
	if lastUserUnitIdx >= 0 {
		anchorIdx = lastUserUnitIdx
	}
	hasTrailingUnits := anchorIdx < len(units)-1

	// Reserve minimum non-system budget for the latest user message (including its non-text overhead)
	// and the latest tool unit if present, so oversized system prompts cannot starve them.
	anchorNonText := 0
	for _, m := range units[anchorIdx] {
		anchorNonText += estimateSingleMessageNonTextTokens(m)
	}
	minNonSysReserve := min(budget/3, 256)
	if hasTrailingUnits {
		minNonSysReserve = min(budget/2, 512)
	}
	if anchorNonText+32 > minNonSysReserve {
		minNonSysReserve = min(anchorNonText+32, (budget*2)/3)
	}
	maxSysBudget := max(budget-minNonSysReserve, budget/4)

	trimmed := false
	sysMsgs, sysTokens, sysTrimmed := trimSystemMessagesToBudget(sysMsgs, maxSysBudget)
	if sysTrimmed {
		trimmed = true
	}

	remaining := max(budget-sysTokens, 0)

	selected := make([]bool, len(units))
	used := 0

	// Reserve room for the latest trailing unit if present so an oversized anchor user message
	// does not consume 100% of remaining and crowd out the latest tool result.
	trailingReserve := 0
	if hasTrailingUnits {
		latestUnit := units[len(units)-1]
		latestCost := estimateUnitTokens(latestUnit)
		latestNonText := 0
		for _, m := range latestUnit {
			latestNonText += estimateSingleMessageNonTextTokens(m)
		}
		desiredReserve := min(latestCost, max(latestNonText+64, remaining/2))
		trailingReserve = min(desiredReserve, remaining)
	}

	// Always include the anchor unit (latest user message, or latest unit if no user message exists).
	anchorUnit := make([]Message, len(units[anchorIdx]))
	copy(anchorUnit, units[anchorIdx])
	anchorBudget := max(remaining-trailingReserve, 0)
	anchorCost := estimateUnitTokens(anchorUnit)
	if anchorCost > anchorBudget {
		if len(anchorUnit) == 1 && anchorUnit[0].Role == "user" {
			nonTextCost := estimateSingleMessageNonTextTokens(anchorUnit[0])
			textBudget := max(anchorBudget-nonTextCost, 0)
			anchorUnit[0].Content = truncateMessageTextHeadTail(anchorUnit[0].Content, textBudget)
			anchorCost = estimateUnitTokens(anchorUnit)
			trimmed = true
		} else if isAssistantToolUnit(anchorUnit) {
			var unitTrimmed bool
			anchorUnit, anchorCost, unitTrimmed = fitAssistantToolUnitToBudget(anchorUnit, anchorBudget)
			if unitTrimmed {
				trimmed = true
			}
		}
	}
	units[anchorIdx] = anchorUnit
	selected[anchorIdx] = true
	used += anchorCost

	// Include trailing units after anchorIdx (e.g., ongoing assistant+tool turns).
	// Prioritize keeping all trailing units if they fit; otherwise walk backward from the latest
	// unit so the newest tool result is NEVER silently dropped—truncating its tool output head+tail instead.
	if hasTrailingUnits {
		totalTrailingCost := 0
		for i := anchorIdx + 1; i < len(units); i++ {
			totalTrailingCost += estimateUnitTokens(units[i])
		}
		if used+totalTrailingCost <= remaining {
			for i := anchorIdx + 1; i < len(units); i++ {
				selected[i] = true
			}
			used += totalTrailingCost
		} else {
			for i := len(units) - 1; i > anchorIdx; i-- {
				avail := max(remaining-used, 0)
				cost := estimateUnitTokens(units[i])
				if cost <= avail {
					selected[i] = true
					used += cost
					continue
				}
				if isAssistantToolUnit(units[i]) {
					// Always keep the latest tool unit via head+tail truncation; keep earlier trailing
					// tool units via truncation only if there is meaningful room beyond fixed framing.
					fixedCost := estimateSingleMessageNonTextTokens(units[i][0])
					for k := 1; k < len(units[i]); k++ {
						fixedCost += estimateSingleMessageNonTextTokens(units[i][k])
					}
					if i == len(units)-1 || avail >= fixedCost+32 {
						fitted, fittedCost, unitTrimmed := fitAssistantToolUnitToBudget(units[i], avail)
						units[i] = fitted
						selected[i] = true
						used += fittedCost
						if unitTrimmed {
							trimmed = true
						}
						continue
					}
				}
				trimmed = true
				break
			}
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
	for i := range units {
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
