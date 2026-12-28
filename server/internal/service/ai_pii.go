package service

import (
	"cmp"
	"encoding/json"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
)

var (
	// Mainland China 18-digit Resident ID card number.
	reCNIDCard = regexp.MustCompile(`\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b`)
	// Mainland China 11-digit mobile phone number.
	reCNPhone = regexp.MustCompile(`(?:^|[^0-9])(1[3-9]\d{9})(?:[^0-9]|$)`)
	// Email addresses.
	reEmailAddr = regexp.MustCompile(`[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}`)
	// Labeled student IDs (e.g., "学号：20260108", "Student ID: S-20260108").
	reLabeledStudentID = regexp.MustCompile(`(?i)((?:学号|学生编号|考号|student\s*id|stu\s*id)\s*[:：#]?\s*)([A-Za-z0-9][A-Za-z0-9\-_]{4,23})`)
)

// PIIEntityBatch groups structured PII entities for atomic batch registration.
type PIIEntityBatch struct {
	StudentNames []string
	ParentNames  []string
	TeacherNames []string
	ClassNames   []string
	StudentIDs   []string
	Emails       []string
	Phones       []string
}

// PIISanitizer provides request-scoped deterministic, reversible pseudonymization
// so minor PII (real names, phone numbers, ID cards, emails, student IDs, class names)
// is never sent in plaintext to third-party LLM providers.
type PIISanitizer struct {
	mu        sync.RWMutex
	forward   map[string]string // original -> placeholder
	reverse   map[string]string // placeholder -> original
	counters  map[string]int
	knownList []string // sorted longest-first on mask
	dirty     bool
}

// NewPIISanitizer constructs a fresh request-scoped PIISanitizer.
func NewPIISanitizer() *PIISanitizer {
	return &PIISanitizer{
		forward:  make(map[string]string),
		reverse:  make(map[string]string),
		counters: make(map[string]int),
	}
}

func (p *PIISanitizer) registerLocked(prefix, raw string) string {
	val := strings.TrimSpace(raw)
	if len([]rune(val)) < 2 {
		return ""
	}
	// Do not register placeholder strings themselves.
	if strings.HasPrefix(val, "[") && strings.HasSuffix(val, "]") {
		return val
	}
	if existing, ok := p.forward[val]; ok {
		return existing
	}
	p.counters[prefix]++
	token := fmt.Sprintf("[%s_%d]", prefix, p.counters[prefix])
	p.forward[val] = token
	p.reverse[token] = val
	p.knownList = append(p.knownList, val)
	p.dirty = true
	return token
}

// RegisterBatch atomically registers multiple categories of PII entities in one lock acquisition.
func (p *PIISanitizer) RegisterBatch(batch PIIEntityBatch) {
	if p == nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, n := range batch.StudentNames {
		p.registerLocked("STUDENT", n)
	}
	for _, n := range batch.ParentNames {
		p.registerLocked("PARENT", n)
	}
	for _, n := range batch.TeacherNames {
		p.registerLocked("TEACHER", n)
	}
	for _, n := range batch.ClassNames {
		p.registerLocked("CLASS", n)
	}
	for _, id := range batch.StudentIDs {
		p.registerLocked("STUDENT_ID", id)
	}
	for _, e := range batch.Emails {
		p.registerLocked("EMAIL", e)
	}
	for _, ph := range batch.Phones {
		p.registerLocked("PHONE", ph)
	}
}

// RegisterStudentName registers one or more student real names (Chinese or English).
func (p *PIISanitizer) RegisterStudentName(names ...string) {
	if p == nil || len(names) == 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, n := range names {
		p.registerLocked("STUDENT", n)
	}
}

// RegisterParentName registers one or more parent/guardian real names.
func (p *PIISanitizer) RegisterParentName(names ...string) {
	if p == nil || len(names) == 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, n := range names {
		p.registerLocked("PARENT", n)
	}
}

// RegisterTeacherName registers one or more teacher real names (Chinese or English).
func (p *PIISanitizer) RegisterTeacherName(names ...string) {
	if p == nil || len(names) == 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, n := range names {
		p.registerLocked("TEACHER", n)
	}
}

// RegisterClassName registers one or more class names.
func (p *PIISanitizer) RegisterClassName(names ...string) {
	if p == nil || len(names) == 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, n := range names {
		p.registerLocked("CLASS", n)
	}
}

// RegisterEmail registers one or more email addresses.
func (p *PIISanitizer) RegisterEmail(emails ...string) {
	if p == nil || len(emails) == 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, e := range emails {
		p.registerLocked("EMAIL", e)
	}
}

// RegisterPhone registers one or more phone numbers.
func (p *PIISanitizer) RegisterPhone(phones ...string) {
	if p == nil || len(phones) == 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, ph := range phones {
		p.registerLocked("PHONE", ph)
	}
}

func (p *PIISanitizer) ensureSortedLocked() {
	if !p.dirty {
		return
	}
	slices.SortFunc(p.knownList, func(a, b string) int {
		return cmp.Compare(len(b), len(a))
	})
	p.dirty = false
}

// HasMappings reports whether any PII entries have been registered or masked.
func (p *PIISanitizer) HasMappings() bool {
	if p == nil {
		return false
	}
	p.mu.RLock()
	defer p.mu.RUnlock()
	return len(p.reverse) > 0
}

// Mask replaces all registered entities and regex-detected PII (ID card, phone, email,
// labeled student ID) with deterministic placeholders.
func (p *PIISanitizer) Mask(text string) string {
	if p == nil || text == "" {
		return text
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	out := text

	// 1. Replace registered structured entities (longest first to avoid partial overlaps).
	p.ensureSortedLocked()
	for _, orig := range p.knownList {
		if strings.Contains(out, orig) {
			out = strings.ReplaceAll(out, orig, p.forward[orig])
		}
	}

	// 2. Mask 18-digit CN Resident ID cards first (before phone regex to avoid sub-matches).
	out = reCNIDCard.ReplaceAllStringFunc(out, func(match string) string {
		return p.registerLocked("ID_CARD", match)
	})

	// 3. Mask emails.
	out = reEmailAddr.ReplaceAllStringFunc(out, func(match string) string {
		return p.registerLocked("EMAIL", match)
	})

	// 4. Mask labeled student IDs (preserve the label prefix, mask the identifier).
	out = reLabeledStudentID.ReplaceAllStringFunc(out, func(match string) string {
		subs := reLabeledStudentID.FindStringSubmatch(match)
		if len(subs) < 3 {
			return match
		}
		tok := p.registerLocked("STUDENT_ID", subs[2])
		if tok == "" {
			return match
		}
		return subs[1] + tok
	})

	// 5. Mask Mainland China 11-digit mobile numbers while preserving surrounding delimiters.
	out = reCNPhone.ReplaceAllStringFunc(out, func(match string) string {
		subs := reCNPhone.FindStringSubmatch(match)
		if len(subs) < 2 {
			return match
		}
		phone := subs[1]
		tok := p.registerLocked("PHONE", phone)
		if tok == "" {
			return match
		}
		return strings.Replace(match, phone, tok, 1)
	})

	return out
}

// MaskSlice returns a masked copy of a string slice.
func (p *PIISanitizer) MaskSlice(items []string) []string {
	if p == nil || len(items) == 0 {
		return items
	}
	out := make([]string, len(items))
	for i, s := range items {
		out[i] = p.Mask(s)
	}
	return out
}

func (p *PIISanitizer) maskJSONValue(v any) any {
	switch val := v.(type) {
	case string:
		return p.Mask(val)
	case map[string]any:
		if val == nil {
			return nil
		}
		out := make(map[string]any, len(val))
		for k, elem := range val {
			out[k] = p.maskJSONValue(elem)
		}
		return out
	case []any:
		if val == nil {
			return nil
		}
		out := make([]any, len(val))
		for i, elem := range val {
			out[i] = p.maskJSONValue(elem)
		}
		return out
	case []string:
		if val == nil {
			return nil
		}
		out := make([]string, len(val))
		for i, elem := range val {
			out[i] = p.Mask(elem)
		}
		return out
	default:
		// Preserve booleans, numbers (float64/int/json.Number), and nil untouched.
		return val
	}
}

func (p *PIISanitizer) maskJSONMap(m map[string]any) map[string]any {
	if m == nil {
		return nil
	}
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[k] = p.maskJSONValue(v)
	}
	return out
}

func (p *PIISanitizer) maskRawJSONArguments(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return raw
	}
	dec := json.NewDecoder(strings.NewReader(trimmed))
	dec.UseNumber()
	var parsed any
	if err := dec.Decode(&parsed); err != nil {
		return p.Mask(raw)
	}
	// Ensure no trailing non-whitespace tokens (malformed concatenated payload).
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return p.Mask(raw)
	}
	masked := p.maskJSONValue(parsed)
	b, err := json.Marshal(masked)
	if err != nil {
		return p.Mask(raw)
	}
	return string(b)
}

// MaskMessages returns a copy of chat messages with all content and historical ToolCalls
// (Arguments & RawArguments) PII-masked while preserving valid JSON structure, keys, and scalar types.
func (p *PIISanitizer) MaskMessages(msgs []ai.Message) []ai.Message {
	if p == nil || len(msgs) == 0 {
		return msgs
	}
	out := make([]ai.Message, len(msgs))
	for i, m := range msgs {
		m.Content = p.Mask(m.Content)
		if len(m.ToolCalls) > 0 {
			maskedCalls := make([]ai.ToolCall, len(m.ToolCalls))
			for j, tc := range m.ToolCalls {
				if tc.Arguments != nil {
					tc.Arguments = p.maskJSONMap(tc.Arguments)
				}
				if tc.RawArguments != "" {
					tc.RawArguments = p.maskRawJSONArguments(tc.RawArguments)
				}
				maskedCalls[j] = tc
			}
			m.ToolCalls = maskedCalls
		}
		out[i] = m
	}
	return out
}

// Restore substitutes placeholders back to their original values for authorized responses.
func (p *PIISanitizer) Restore(text string) string {
	if p == nil || text == "" {
		return text
	}
	p.mu.RLock()
	defer p.mu.RUnlock()
	if len(p.reverse) == 0 {
		return text
	}
	out := text
	for tok, orig := range p.reverse {
		if strings.Contains(out, tok) {
			out = strings.ReplaceAll(out, tok, orig)
		}
	}
	return out
}

// RestoreSlice returns a copy of a string slice with placeholders restored.
func (p *PIISanitizer) RestoreSlice(items []string) []string {
	if p == nil || len(items) == 0 {
		return items
	}
	p.mu.RLock()
	defer p.mu.RUnlock()
	if len(p.reverse) == 0 {
		return items
	}
	out := make([]string, len(items))
	for i, s := range items {
		restored := s
		for tok, orig := range p.reverse {
			if strings.Contains(restored, tok) {
				restored = strings.ReplaceAll(restored, tok, orig)
			}
		}
		out[i] = restored
	}
	return out
}

// RestoreAIGradeSuggestion restores PII placeholders inside an AI grade suggestion.
func (p *PIISanitizer) RestoreAIGradeSuggestion(s ai.AIGradeSuggestion) ai.AIGradeSuggestion {
	if p == nil || !p.HasMappings() {
		return s
	}
	s.Feedback = p.Restore(s.Feedback)
	s.Strengths = p.RestoreSlice(s.Strengths)
	s.Weaknesses = p.RestoreSlice(s.Weaknesses)
	s.KnowledgeGaps = p.RestoreSlice(s.KnowledgeGaps)
	for i := range s.RubricScores {
		s.RubricScores[i].Comment = p.Restore(s.RubricScores[i].Comment)
		s.RubricScores[i].Criterion = p.Restore(s.RubricScores[i].Criterion)
	}
	return s
}

// RestoreWeeklyReportResult restores PII placeholders inside a parent weekly report AI result.
func (p *PIISanitizer) RestoreWeeklyReportResult(r ai.ParentWeeklyReportAIResult) ai.ParentWeeklyReportAIResult {
	if p == nil || !p.HasMappings() {
		return r
	}
	r.Title = p.Restore(r.Title)
	r.Summary = p.Restore(r.Summary)
	r.Highlights = p.RestoreSlice(r.Highlights)
	r.WeakPoints = p.RestoreSlice(r.WeakPoints)
	r.StudyHabits = p.RestoreSlice(r.StudyHabits)
	r.ParentTips = p.RestoreSlice(r.ParentTips)
	for i := range r.ParentActionItems {
		r.ParentActionItems[i].Title = p.Restore(r.ParentActionItems[i].Title)
		r.ParentActionItems[i].OpeningScript = p.Restore(r.ParentActionItems[i].OpeningScript)
	}
	return r
}

// RestoreParseExamResponse restores PII placeholders inside a parsed exam assignment draft.
func (p *PIISanitizer) RestoreParseExamResponse(r ai.ParseExamResponse) ai.ParseExamResponse {
	if p == nil || !p.HasMappings() {
		return r
	}
	r.TitleZh = p.Restore(r.TitleZh)
	r.TitleEn = p.Restore(r.TitleEn)
	r.DescriptionZh = p.Restore(r.DescriptionZh)
	r.DescriptionEn = p.Restore(r.DescriptionEn)
	for i := range r.Questions {
		r.Questions[i].Prompt = p.Restore(r.Questions[i].Prompt)
		if len(r.Questions[i].Options) > 0 {
			r.Questions[i].Options = p.RestoreSlice(r.Questions[i].Options)
		}
		r.Questions[i].AnswerKey = p.Restore(r.Questions[i].AnswerKey)
	}
	for i := range r.Rubric {
		r.Rubric[i].Criterion = p.Restore(r.Rubric[i].Criterion)
		r.Rubric[i].Description = p.Restore(r.Rubric[i].Description)
	}
	if len(r.Warnings) > 0 {
		r.Warnings = p.RestoreSlice(r.Warnings)
	}
	return r
}

// PIIStreamRestorer buffers incomplete placeholder prefixes (e.g. "[STUD") across SSE chunks
// so placeholders split across stream deltas are cleanly restored.
type PIIStreamRestorer struct {
	sanitizer *PIISanitizer
	pending   strings.Builder
}

const maxPlaceholderTailLen = 24

// NewPIIStreamRestorer creates a streaming restorer bound to a PIISanitizer.
func NewPIIStreamRestorer(s *PIISanitizer) *PIIStreamRestorer {
	return &PIIStreamRestorer{sanitizer: s}
}

// Push feeds a stream delta and returns the portion safe to emit immediately.
func (r *PIIStreamRestorer) Push(delta string) string {
	if r == nil || r.sanitizer == nil || !r.sanitizer.HasMappings() {
		return delta
	}
	r.pending.WriteString(delta)
	buf := r.pending.String()
	r.pending.Reset()

	// Restore any complete placeholders already present.
	buf = r.sanitizer.Restore(buf)

	// Check if there is an unclosed '[' near the end that could be a split placeholder.
	lastOpen := strings.LastIndex(buf, "[")
	if lastOpen >= 0 && !strings.Contains(buf[lastOpen:], "]") && len(buf)-lastOpen <= maxPlaceholderTailLen {
		r.pending.WriteString(buf[lastOpen:])
		return buf[:lastOpen]
	}
	return buf
}

// Flush flushes any remaining buffered text at stream completion.
func (r *PIIStreamRestorer) Flush() string {
	if r == nil || r.pending.Len() == 0 {
		return ""
	}
	rem := r.pending.String()
	r.pending.Reset()
	if r.sanitizer != nil {
		return r.sanitizer.Restore(rem)
	}
	return rem
}
