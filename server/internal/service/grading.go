package service

import (
	"encoding/json"
	"fmt"
	"math"
	"math/big"
	"regexp"
	"slices"
	"strings"
)

// AssignmentQuestion mirrors src/shared/types.ts AssignmentQuestion.
type AssignmentQuestion struct {
	ID            string   `json:"id"`
	Prompt        string   `json:"prompt"`
	Points        int      `json:"points"`
	Type          string   `json:"type"`
	Options       []string `json:"options,omitempty"`
	OptionKeys    []string `json:"optionKeys,omitempty"`
	AllowMultiple bool     `json:"allowMultiple,omitempty"`
	AnswerKey     string   `json:"answerKey,omitempty"`
}

const (
	MultiSelectScoringAllOrNothing   = "all_or_nothing"
	MultiSelectScoringHalfForPartial = "half_for_partial"
	MultiSelectScoringProportional   = "proportional"
)

// NormalizeMultiSelectScoring normalizes a multi-select scoring mode with backward-compatible default.
func NormalizeMultiSelectScoring(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case MultiSelectScoringHalfForPartial:
		return MultiSelectScoringHalfForPartial
	case MultiSelectScoringProportional:
		return MultiSelectScoringProportional
	default:
		return MultiSelectScoringAllOrNothing
	}
}

// QuestionGradeSummary represents dynamically computed per-question grading feedback for graded submissions.
type QuestionGradeSummary struct {
	QuestionID    string   `json:"questionId"`
	IsObjective   bool     `json:"isObjective"`
	IsCorrect     *bool    `json:"isCorrect,omitempty"`
	EarnedPoints  *float64 `json:"earnedPoints,omitempty"`
	MaxPoints     int      `json:"maxPoints"`
	StudentAnswer string   `json:"studentAnswer"`
	AnswerKey     string   `json:"answerKey,omitempty"`
	Comment       string   `json:"comment,omitempty"`
}

// IsObjectiveAssignmentQuestion reports whether an assignment question can be deterministically auto-graded.
func IsObjectiveAssignmentQuestion(q AssignmentQuestion) bool {
	if strings.TrimSpace(q.AnswerKey) == "" {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(q.Type)) {
	case "single_choice", "single-choice", "multiple_choice", "multiple-choice", "true_false", "true-false":
		return true
	default:
		return false
	}
}

// BuildQuestionGradeSummaries dynamically computes per-question objective grading results
// and merges teacher-recorded per-question scores & comments from question_scores_json (zero schema changes).
func BuildQuestionGradeSummaries(
	questions []AssignmentQuestion,
	answers []map[string]any,
	questionScores ...[]QuestionScoreItem,
) []QuestionGradeSummary {
	return BuildQuestionGradeSummariesWithPolicy(questions, answers, MultiSelectScoringAllOrNothing, questionScores...)
}

// BuildQuestionGradeSummariesWithPolicy computes per-question grading summaries using the configured
// multi-select scoring policy for objective questions.
func BuildQuestionGradeSummariesWithPolicy(
	questions []AssignmentQuestion,
	answers []map[string]any,
	multiSelectScoring string,
	questionScores ...[]QuestionScoreItem,
) []QuestionGradeSummary {
	if len(questions) == 0 {
		return []QuestionGradeSummary{}
	}
	ansByQID := make(map[string]string, len(answers))
	for _, a := range answers {
		qid, _ := a["questionId"].(string)
		ans, _ := a["answer"].(string)
		if qid != "" {
			ansByQID[qid] = ans
		}
	}
	scoreByQID := make(map[string]QuestionScoreItem)
	for _, list := range questionScores {
		for _, item := range list {
			qid := strings.TrimSpace(item.QuestionID)
			if qid != "" {
				scoreByQID[qid] = item
			}
		}
	}
	out := make([]QuestionGradeSummary, 0, len(questions))
	for _, q := range questions {
		pts := q.Points
		if pts <= 0 {
			pts = 10
		}
		studentAns := ansByQID[q.ID]
		summary := QuestionGradeSummary{
			QuestionID:    q.ID,
			IsObjective:   IsObjectiveAssignmentQuestion(q),
			MaxPoints:     pts,
			StudentAnswer: studentAns,
			AnswerKey:     strings.TrimSpace(q.AnswerKey),
		}
		if summary.IsObjective {
			ratio := GradeObjectiveAssignmentQuestionRatio(studentAns, q, multiSelectScoring)
			earned := math.Round(float64(pts)*ratio*100) / 100
			correct := ratio >= 0.999999
			summary.IsCorrect = &correct
			summary.EarnedPoints = &earned
		}
		if recorded, ok := scoreByQID[q.ID]; ok {
			comment := strings.TrimSpace(recorded.Comment)
			if comment != "" {
				summary.Comment = comment
			}
			if !summary.IsObjective {
				earned := math.Round(recorded.Score*100) / 100
				if earned < 0 {
					earned = 0
				}
				summary.EarnedPoints = &earned
				if recorded.IsCorrect != nil {
					v := *recorded.IsCorrect
					summary.IsCorrect = &v
				}
			} else if !recorded.AutoGraded {
				// Allow teacher manual override score on objective questions if explicitly set
				earned := math.Round(recorded.Score*100) / 100
				if earned < 0 {
					earned = 0
				}
				summary.EarnedPoints = &earned
				if recorded.IsCorrect != nil {
					v := *recorded.IsCorrect
					summary.IsCorrect = &v
				}
			}
		}
		out = append(out, summary)
	}
	return out
}

// PracticeQuestionItem mirrors src/shared/types.ts PracticeQuestionItem.
type PracticeQuestionItem struct {
	ID              string   `json:"id"`
	Prompt          string   `json:"prompt"`
	Type            string   `json:"type"`
	Options         []string `json:"options,omitempty"`
	Hint            string   `json:"hint"`
	ReferenceAnswer string   `json:"referenceAnswer"`
	Explanation     string   `json:"explanation"`
	Points          int      `json:"points"`
}

var (
	reNormPunct      = regexp.MustCompile(`[\s,.;:!?'"()\[\]{}，。；：！？、“”‘’（）【】]+`)
	reLatexFrac      = regexp.MustCompile(`\\(?:d|t)?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}`)
	reLatexFracShort = regexp.MustCompile(`\\(?:d|t)?frac\s*([0-9a-z])\s*([0-9a-z])`)
	reLatexCmdStrip  = regexp.MustCompile(`\\(?:left|right|displaystyle|textstyle|mathrm|text|mathbf|operatorname|quad|qquad|,|;|:|!)`)
	reNormPercent    = regexp.MustCompile(`(\d+(?:\.\d+)?)\s*%`)
	reNormFraction   = regexp.MustCompile(`(\d+)\s*/\s*(\d+)`)
	reNormDecimal    = regexp.MustCompile(`(\d+\.\d+(?:\.\d+)*)`)
	reSingleLetter   = regexp.MustCompile(`^[A-Fa-f]$`)
	reLeadingLetter  = regexp.MustCompile(`^([A-Fa-f])\s*[.、:：)\]]`)
	reStripPrefix    = regexp.MustCompile(`^[A-Fa-f]\s*[.、:：)\]]\s*`)
	reMultiSplit     = regexp.MustCompile(`[,，;；|\s]+`)
	reMathExpr       = regexp.MustCompile(`[a-z]\s*=\s*-?\d+(?:\.\d+)?|-?\d+(?:\.\d+)?(?:/\d+)?`)
	reEnglishWord    = regexp.MustCompile(`[a-z]{3,}`)
	reCJKSegment     = regexp.MustCompile(`[\p{Han}]{2,}`)
	keywordStopWords = map[string]struct{}{
		"the": {}, "and": {}, "for": {}, "that": {}, "with": {}, "this": {}, "from": {},
		"into": {}, "then": {}, "than": {}, "when": {}, "what": {}, "which": {}, "where": {},
		"have": {}, "will": {}, "your": {}, "answer": {}, "because": {}, "therefore": {},
		"所以": {}, "因为": {}, "然后": {}, "可以": {}, "应该": {}, "答案": {}, "解析": {},
		"步骤": {}, "我们": {}, "一个": {}, "这个": {}, "就是": {},
	}
)

// StripAnswerKeysForStudent returns a copy of questions with AnswerKey cleared
// whenever revealAnswers is false (i.e. student has not been graded yet).
func StripAnswerKeysForStudent(questions []AssignmentQuestion, revealAnswers bool) []AssignmentQuestion {
	if len(questions) == 0 {
		return []AssignmentQuestion{}
	}
	if revealAnswers {
		out := make([]AssignmentQuestion, len(questions))
		copy(out, questions)
		return out
	}
	out := make([]AssignmentQuestion, len(questions))
	for i, q := range questions {
		q.AnswerKey = ""
		out[i] = q
	}
	return out
}

func normalizeAnswerForCheck(text string) string {
	s := strings.ToLower(text)

	// 1. Strip inline/display LaTeX wrappers and formatting commands.
	s = strings.ReplaceAll(s, `\%`, "%")
	s = strings.ReplaceAll(s, `\times`, "*")
	s = strings.ReplaceAll(s, `\cdot`, "*")
	s = strings.ReplaceAll(s, `\div`, "/")
	s = strings.ReplaceAll(s, "$$", "")
	s = strings.ReplaceAll(s, "$", "")
	s = strings.ReplaceAll(s, `\(`, "")
	s = strings.ReplaceAll(s, `\)`, "")
	s = strings.ReplaceAll(s, `\[`, "")
	s = strings.ReplaceAll(s, `\]`, "")
	s = reLatexCmdStrip.ReplaceAllString(s, "")
	for range 3 {
		next := reLatexFrac.ReplaceAllString(s, "$1/$2")
		if next == s {
			break
		}
		s = next
	}
	s = reLatexFracShort.ReplaceAllString(s, "$1/$2")

	// 2. Canonicalize percentages, fractions, and decimals to reduced rational form via big.Rat
	// so equivalent forms such as \frac{1}{2}, 1/2, 0.5, and 50% normalize identically.
	s = reNormPercent.ReplaceAllStringFunc(s, func(m string) string {
		sub := reNormPercent.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		r, ok := new(big.Rat).SetString(sub[1])
		if !ok {
			return m
		}
		r.Quo(r, big.NewRat(100, 1))
		return r.RatString()
	})
	s = reNormFraction.ReplaceAllStringFunc(s, func(m string) string {
		sub := reNormFraction.FindStringSubmatch(m)
		if len(sub) < 3 {
			return m
		}
		num, ok1 := new(big.Int).SetString(sub[1], 10)
		den, ok2 := new(big.Int).SetString(sub[2], 10)
		if !ok1 || !ok2 || den.Sign() <= 0 {
			return m
		}
		return new(big.Rat).SetFrac(num, den).RatString()
	})
	s = reNormDecimal.ReplaceAllStringFunc(s, func(m string) string {
		if strings.Count(m, ".") != 1 {
			return m
		}
		r, ok := new(big.Rat).SetString(m)
		if !ok {
			return m
		}
		return r.RatString()
	})

	return strings.TrimSpace(reNormPunct.ReplaceAllString(s, ""))
}

func extractOptionLetter(text string) string {
	trimmed := strings.TrimSpace(text)
	if reSingleLetter.MatchString(trimmed) {
		return strings.ToUpper(trimmed)
	}
	m := reLeadingLetter.FindStringSubmatch(trimmed)
	if len(m) > 1 {
		return strings.ToUpper(m[1])
	}
	return ""
}

func stripOptionPrefix(text string) string {
	return strings.TrimSpace(reStripPrefix.ReplaceAllString(strings.TrimSpace(text), ""))
}

// GradeMultipleChoiceAnswer checks a single-choice student answer against referenceAnswer & options.
func GradeMultipleChoiceAnswer(studentAnswer, referenceAnswer string, options []string) bool {
	trimmedStudent := strings.TrimSpace(studentAnswer)
	trimmedRef := strings.TrimSpace(referenceAnswer)
	if trimmedStudent == "" || trimmedRef == "" {
		return false
	}

	normStudent := normalizeAnswerForCheck(trimmedStudent)
	normRef := normalizeAnswerForCheck(trimmedRef)
	if normStudent == normRef {
		return true
	}

	refLetter := extractOptionLetter(trimmedRef)
	refBodyNorm := normalizeAnswerForCheck(stripOptionPrefix(trimmedRef))

	matchedOption := ""
	matchedOptionIdx := -1
	for i, opt := range options {
		optLetter := extractOptionLetter(opt)
		if optLetter == "" {
			optLetter = string(rune('A' + i))
		}
		optNorm := normalizeAnswerForCheck(opt)
		optBodyNorm := normalizeAnswerForCheck(stripOptionPrefix(opt))
		if optNorm == normRef ||
			(refBodyNorm != "" && optBodyNorm == refBodyNorm) ||
			(refLetter != "" && optLetter == refLetter) {
			matchedOption = opt
			matchedOptionIdx = i
			break
		}
	}

	studentLetter := extractOptionLetter(trimmedStudent)
	studentBodyNorm := normalizeAnswerForCheck(stripOptionPrefix(trimmedStudent))

	if matchedOptionIdx >= 0 {
		canonicalLetter := extractOptionLetter(matchedOption)
		if canonicalLetter == "" {
			canonicalLetter = string(rune('A' + matchedOptionIdx))
		}
		canonicalNorm := normalizeAnswerForCheck(matchedOption)
		canonicalBodyNorm := normalizeAnswerForCheck(stripOptionPrefix(matchedOption))

		if normStudent == canonicalNorm || (studentBodyNorm != "" && studentBodyNorm == canonicalBodyNorm) {
			return true
		}
		if studentLetter != "" && studentLetter == canonicalLetter {
			if studentBodyNorm == "" || studentBodyNorm == canonicalBodyNorm {
				return true
			}
		}
		return false
	}

	if refLetter != "" && studentLetter != "" && refLetter == studentLetter {
		return true
	}
	return refBodyNorm != "" && studentBodyNorm != "" && refBodyNorm == studentBodyNorm
}

// GradeObjectiveAssignmentQuestionRatio grades an objective question and returns a score ratio in [0, 1].
// For multi-select questions:
//   - Any wrong option selected => 0.0
//   - Exact match => 1.0
//   - Proper non-empty subset (missing some correct options, no wrong options):
//   - all_or_nothing => 0.0
//   - half_for_partial => 0.5
//   - proportional => len(ansTokens) / len(refTokens)
func GradeObjectiveAssignmentQuestionRatio(studentAnswer string, question AssignmentQuestion, multiSelectScoring string) float64 {
	ref := strings.TrimSpace(question.AnswerKey)
	ans := strings.TrimSpace(studentAnswer)
	if ref == "" || ans == "" {
		return 0
	}

	if question.AllowMultiple {
		parseSet := func(raw string) []string {
			seen := make(map[string]struct{})
			for _, part := range reMultiSplit.Split(raw, -1) {
				part = strings.TrimSpace(part)
				if part == "" {
					continue
				}
				tok := extractOptionLetter(part)
				if tok == "" {
					tok = normalizeAnswerForCheck(part)
				}
				if tok != "" {
					seen[tok] = struct{}{}
				}
			}
			res := make([]string, 0, len(seen))
			for k := range seen {
				res = append(res, k)
			}
			slices.Sort(res)
			return res
		}
		refTokens := parseSet(ref)
		ansTokens := parseSet(ans)
		if len(refTokens) == 0 || len(ansTokens) == 0 {
			return 0
		}
		refSet := make(map[string]struct{}, len(refTokens))
		for _, tok := range refTokens {
			refSet[tok] = struct{}{}
		}
		matched := 0
		for _, tok := range ansTokens {
			if _, ok := refSet[tok]; !ok {
				// Any wrong option immediately yields 0 credit.
				return 0
			}
			matched++
		}
		if matched == len(refTokens) {
			return 1
		}
		switch NormalizeMultiSelectScoring(multiSelectScoring) {
		case MultiSelectScoringHalfForPartial:
			return 0.5
		case MultiSelectScoringProportional:
			return float64(matched) / float64(len(refTokens))
		default:
			return 0
		}
	}

	if question.Type == "true_false" || question.Type == "true-false" {
		normTF := func(raw string) string {
			v := strings.ToLower(strings.TrimSpace(raw))
			switch v {
			case "true", "t", "1", "yes", "正确", "对", "是", "√":
				return "true"
			case "false", "f", "0", "no", "错误", "错", "否", "×":
				return "false"
			default:
				return ""
			}
		}
		if a, r := normTF(ans), normTF(ref); a != "" && r != "" {
			if a == r {
				return 1
			}
			return 0
		}
	}

	if GradeMultipleChoiceAnswer(ans, ref, question.Options) {
		return 1
	}
	return 0
}

// GradeObjectiveAssignmentQuestion grades single- or multi-select multiple-choice assignment questions
// using strict full-credit matching (all_or_nothing).
func GradeObjectiveAssignmentQuestion(studentAnswer string, question AssignmentQuestion) bool {
	return GradeObjectiveAssignmentQuestionRatio(studentAnswer, question, MultiSelectScoringAllOrNothing) >= 0.999999
}

func extractKeyPoints(referenceAnswer string) []string {
	tokens := make([]string, 0)
	seen := make(map[string]struct{})
	add := func(tok string) {
		if tok == "" {
			return
		}
		if _, ok := seen[tok]; !ok {
			seen[tok] = struct{}{}
			tokens = append(tokens, tok)
		}
	}

	lower := strings.ToLower(referenceAnswer)
	for _, m := range reMathExpr.FindAllString(lower, -1) {
		add(strings.ReplaceAll(m, " ", ""))
	}
	for _, w := range reEnglishWord.FindAllString(lower, -1) {
		if _, stop := keywordStopWords[w]; !stop {
			add(w)
		}
	}
	for _, seg := range reCJKSegment.FindAllString(referenceAnswer, -1) {
		runes := []rune(seg)
		if len(runes) <= 4 {
			if _, stop := keywordStopWords[seg]; !stop {
				add(seg)
			}
		} else {
			for i := 0; i <= len(runes)-2; i += 2 {
				piece := string(runes[i : i+2])
				if _, stop := keywordStopWords[piece]; !stop {
					add(piece)
				}
			}
		}
	}
	if len(tokens) > 12 {
		tokens = tokens[:12]
	}
	return tokens
}

// QuestionScoreItem mirrors src/shared/types.ts QuestionScoreItem.
type QuestionScoreItem struct {
	QuestionID string  `json:"questionId"`
	Score      float64 `json:"score"`
	MaxPoints  float64 `json:"maxPoints"`
	AutoGraded bool    `json:"autoGraded,omitempty"`
	IsCorrect  *bool   `json:"isCorrect,omitempty"`
	Comment    string  `json:"comment,omitempty"`
}

// AutoObjectiveQuestionResult records per-question objective auto-grading detail.
type AutoObjectiveQuestionResult struct {
	QuestionID    string  `json:"questionId"`
	StudentAnswer string  `json:"studentAnswer"`
	CorrectAnswer string  `json:"correctAnswer"`
	IsCorrect     bool    `json:"isCorrect"`
	EarnedPoints  float64 `json:"earnedPoints"`
	MaxPoints     float64 `json:"maxPoints"`
}

// AutoObjectiveSummary records aggregate objective auto-grading results for a submission.
type AutoObjectiveSummary struct {
	Earned         float64                       `json:"earned"`
	Possible       float64                       `json:"possible"`
	CorrectCount   int                           `json:"correctCount"`
	TotalObjective int                           `json:"totalObjective"`
	TotalQuestions int                           `json:"totalQuestions"`
	AllObjective   bool                          `json:"allObjective"`
	BKTRecorded    bool                          `json:"bktRecorded,omitempty"`
	Items          []AutoObjectiveQuestionResult `json:"items"`
}

// ShouldRecordQuizBKT ensures objective quiz BKT write-back is idempotent across retries/resubmissions.
// It returns true on first objective grading or after a teacher returns a submission for revision.
func ShouldRecordQuizBKT(prevStatus string, prevAutoSummaryJSON *string) bool {
	if prevStatus == "returned" {
		return true
	}
	if prevAutoSummaryJSON == nil || strings.TrimSpace(*prevAutoSummaryJSON) == "" {
		return true
	}
	var prev AutoObjectiveSummary
	if err := json.Unmarshal([]byte(*prevAutoSummaryJSON), &prev); err != nil {
		return true
	}
	return !prev.BKTRecorded
}

// ObjectiveEvalResult holds the complete outcome of evaluating objective questions on submission.
type ObjectiveEvalResult struct {
	AllObjective        bool
	HasObjective        bool
	AutoObjectiveScore  *float64
	AutoSummary         *AutoObjectiveSummary
	QuestionScores      []QuestionScoreItem
	FinalAutoScore      *float64
	FinalAutoFeedback   *string
	ShouldAutoFinalize  bool
}

// IsObjectiveQuestionType reports whether a question type is auto-gradable when an AnswerKey is present.
func IsObjectiveQuestionType(qType string) bool {
	switch strings.ToLower(strings.TrimSpace(qType)) {
	case "single_choice", "single-choice", "multiple_choice", "multiple-choice", "true_false", "true-false":
		return true
	default:
		return false
	}
}

// EvaluateObjectiveQuestions evaluates all objective questions with answer keys in a submission
// using the default all_or_nothing multi-select policy.
func EvaluateObjectiveQuestions(questions []AssignmentQuestion, answersByQID map[string]string, maxScore int) ObjectiveEvalResult {
	return EvaluateObjectiveQuestionsWithPolicy(questions, answersByQID, maxScore, MultiSelectScoringAllOrNothing)
}

// EvaluateObjectiveQuestionsWithPolicy evaluates all objective questions with answer keys in a submission
// using the configured multi-select partial-credit policy.
// - For mixed assignments (objective + subjective), it retains AutoObjectiveScore, AutoSummary, and
//   initial QuestionScores for objective items while setting ShouldAutoFinalize=false.
// - For all-objective assignments, it sets ShouldAutoFinalize=true and computes the scaled FinalAutoScore.
func EvaluateObjectiveQuestionsWithPolicy(questions []AssignmentQuestion, answersByQID map[string]string, maxScore int, multiSelectScoring string) ObjectiveEvalResult {
	res := ObjectiveEvalResult{
		QuestionScores: make([]QuestionScoreItem, 0),
	}
	if len(questions) == 0 {
		return res
	}

	policy := NormalizeMultiSelectScoring(multiSelectScoring)
	allObjective := true
	autoEarned := 0.0
	autoPossible := 0.0
	correctCount := 0
	totalObjective := 0
	items := make([]AutoObjectiveQuestionResult, 0)

	for _, q := range questions {
		isObj := IsObjectiveQuestionType(q.Type) && strings.TrimSpace(q.AnswerKey) != ""
		if !isObj {
			allObjective = false
			continue
		}
		totalObjective++
		pts := float64(q.Points)
		if pts <= 0 {
			pts = 10
		}
		autoPossible += pts
		stuAns := strings.TrimSpace(answersByQID[q.ID])
		ratio := GradeObjectiveAssignmentQuestionRatio(stuAns, q, policy)
		isCorrect := ratio >= 0.999999
		earned := math.Round(pts*ratio*100) / 100
		autoEarned += earned
		if isCorrect {
			correctCount++
		}
		correctFlag := isCorrect
		items = append(items, AutoObjectiveQuestionResult{
			QuestionID:    q.ID,
			StudentAnswer: stuAns,
			CorrectAnswer: strings.TrimSpace(q.AnswerKey),
			IsCorrect:     isCorrect,
			EarnedPoints:  earned,
			MaxPoints:     pts,
		})
		res.QuestionScores = append(res.QuestionScores, QuestionScoreItem{
			QuestionID: q.ID,
			Score:      earned,
			MaxPoints:  pts,
			AutoGraded: true,
			IsCorrect:  &correctFlag,
		})
	}

	res.AllObjective = allObjective && totalObjective > 0
	res.HasObjective = totalObjective > 0

	if totalObjective > 0 {
		earnedVal := math.Round(autoEarned*100) / 100
		res.AutoObjectiveScore = &earnedVal
		res.AutoSummary = &AutoObjectiveSummary{
			Earned:         earnedVal,
			Possible:       math.Round(autoPossible*100) / 100,
			CorrectCount:   correctCount,
			TotalObjective: totalObjective,
			TotalQuestions: len(questions),
			AllObjective:   res.AllObjective,
			Items:          items,
		}
	}

	if res.AllObjective && autoPossible > 0 {
		effectiveMax := maxScore
		if effectiveMax <= 0 {
			effectiveMax = int(math.Round(autoPossible))
		}
		scaled := math.Round((autoEarned/autoPossible)*float64(effectiveMax)*100) / 100
		res.FinalAutoScore = &scaled
		fb := fmt.Sprintf("客观题自动批改完成：答对 %d/%d 题（%g/%g 分）", correctCount, totalObjective, math.Round(autoEarned*100)/100, autoPossible)
		res.FinalAutoFeedback = &fb
		res.ShouldAutoFinalize = true
	}

	return res
}

// ValidateAndSummarizeQuestionScores validates per-question scores against assignment questions & maxScore,
// returning the final total score (using explicitScore if provided, otherwise summing questionScores).
func ValidateAndSummarizeQuestionScores(
	items []QuestionScoreItem,
	questions []AssignmentQuestion,
	explicitScore *float64,
	maxScore int,
) (float64, []QuestionScoreItem, error) {
	qByID := make(map[string]AssignmentQuestion, len(questions))
	for _, q := range questions {
		qByID[q.ID] = q
	}

	normalized := make([]QuestionScoreItem, 0, len(items))
	sum := 0.0
	for _, item := range items {
		qid := strings.TrimSpace(item.QuestionID)
		if qid == "" {
			return 0, nil, fmt.Errorf("questionId is required in questionScores")
		}
		if math.IsNaN(item.Score) || math.IsInf(item.Score, 0) || item.Score < 0 {
			return 0, nil, fmt.Errorf("score for question %s must be non-negative", qid)
		}
		maxPts := item.MaxPoints
		if q, ok := qByID[qid]; ok && q.Points > 0 {
			maxPts = float64(q.Points)
		}
		if maxPts > 0 && item.Score > maxPts+0.001 {
			return 0, nil, fmt.Errorf("score for question %s exceeds maxPoints (%g)", qid, maxPts)
		}
		sc := math.Round(item.Score*100) / 100
		sum += sc
		normalized = append(normalized, QuestionScoreItem{
			QuestionID: qid,
			Score:      sc,
			MaxPoints:  maxPts,
			AutoGraded: item.AutoGraded,
			IsCorrect:  item.IsCorrect,
			Comment:    strings.TrimSpace(item.Comment),
		})
	}

	finalScore := 0.0
	if explicitScore != nil {
		finalScore = math.Round(*explicitScore*100) / 100
	} else if len(normalized) > 0 {
		finalScore = math.Round(sum*100) / 100
		if maxScore > 0 && finalScore > float64(maxScore) {
			finalScore = float64(maxScore)
		}
	} else {
		return 0, nil, fmt.Errorf("score or questionScores is required")
	}

	if finalScore < 0 || (maxScore > 0 && finalScore > float64(maxScore)) {
		return 0, nil, fmt.Errorf("score must be between 0 and %d", maxScore)
	}
	return finalScore, normalized, nil
}

// GradeSubjectiveByKeyPoints grades a subjective practice answer deterministically by key points.
func GradeSubjectiveByKeyPoints(studentAnswer string, question PracticeQuestionItem) (isCorrect bool, earnedPoints int, feedback string) {
	normStudent := normalizeAnswerForCheck(studentAnswer)
	normRef := normalizeAnswerForCheck(question.ReferenceAnswer)

	if normStudent == "" {
		return false, 0, fmt.Sprintf("未作答，建议对照解析复盘关键步骤：%s", question.Explanation)
	}
	if normRef != "" && (normStudent == normRef || strings.Contains(normStudent, normRef)) {
		return true, question.Points, "回答正确，思路清晰！"
	}

	keyPoints := extractKeyPoints(question.ReferenceAnswer)
	if len(keyPoints) == 0 {
		return false, 0, fmt.Sprintf("建议对照解析复盘关键步骤：%s", question.Explanation)
	}

	normStudentLower := strings.ReplaceAll(strings.ToLower(studentAnswer), " ", "")
	matched := 0
	for _, kp := range keyPoints {
		if strings.Contains(normStudentLower, kp) || strings.Contains(normStudent, normalizeAnswerForCheck(kp)) {
			matched++
		}
	}

	hitRatio := float64(matched) / float64(len(keyPoints))
	if hitRatio >= 0.75 && matched >= 1 {
		return true, question.Points, "回答准确，关键要点已覆盖！"
	}
	if hitRatio >= 0.4 && (matched >= 2 || len(keyPoints) <= 2) {
		return false, int(math.Round(float64(question.Points) * hitRatio)), fmt.Sprintf("答出了部分要点，建议结合解析补全细节：%s", question.Explanation)
	}
	return false, 0, fmt.Sprintf("核心要点未命中，建议对照解析重新梳理：%s", question.Explanation)
}
