package service

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// KnowledgeObservationInput describes a single student performance observation for BKT mastery update.
type KnowledgeObservationInput struct {
	StudentID          string
	SchoolID           string
	NodeID             string
	KnowledgePointName string
	Subject            string
	TextbookID         string
	ChapterID          string
	IdempotencyKey     string
	Source             string
	IsCorrect          bool
}

// KnowledgeNodeLookup specifies identifiers used to resolve or auto-create a knowledge_nodes record.
type KnowledgeNodeLookup struct {
	NodeID             string
	KnowledgePointName string
	Subject            string
	TextbookID         string
	ChapterID          string
}

type knowledgeNodeCandidate struct {
	ID          string
	SubjectCode string
	SubjectZh   string
	SubjectEn   string
	NameZh      string
	NameEn      string
}

// canonicalizeSubjectHint maps Chinese/English subject labels or course names to a canonical subject_code.
func canonicalizeSubjectHint(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" {
		return ""
	}
	switch {
	case s == "math" || strings.Contains(s, "math") || strings.Contains(s, "数学") || strings.Contains(s, "代数") || strings.Contains(s, "几何"):
		return "math"
	case s == "physics" || strings.Contains(s, "phys") || strings.Contains(s, "物理"):
		return "physics"
	case s == "chemistry" || strings.Contains(s, "chem") || strings.Contains(s, "化学"):
		return "chemistry"
	case s == "biology" || strings.Contains(s, "bio") || strings.Contains(s, "生物"):
		return "biology"
	case s == "english" || strings.Contains(s, "english") || strings.Contains(s, "英语"):
		return "english"
	case s == "chinese" || strings.Contains(s, "chinese") || strings.Contains(s, "语文"):
		return "chinese"
	case s == "history" || strings.Contains(s, "history") || strings.Contains(s, "历史"):
		return "history"
	case s == "geography" || strings.Contains(s, "geo") || strings.Contains(s, "地理"):
		return "geography"
	case s == "politics" || s == "morality" || strings.Contains(s, "politic") || strings.Contains(s, "道德与法治") || strings.Contains(s, "政治"):
		return "politics"
	default:
		return s
	}
}

func matchesSubjectHint(subjectHint, subjectCode, subjectZh, subjectEn string) bool {
	hint := strings.TrimSpace(subjectHint)
	if hint == "" {
		return true
	}
	lowerHint := strings.ToLower(hint)
	if strings.EqualFold(strings.TrimSpace(subjectCode), hint) ||
		strings.TrimSpace(subjectZh) == hint ||
		strings.EqualFold(strings.TrimSpace(subjectEn), hint) {
		return true
	}
	if subjectZh != "" && strings.Contains(hint, strings.TrimSpace(subjectZh)) {
		return true
	}
	if subjectEn != "" && strings.Contains(lowerHint, strings.ToLower(strings.TrimSpace(subjectEn))) {
		return true
	}
	canonHint := canonicalizeSubjectHint(hint)
	if canonHint == "" {
		return false
	}
	if canonicalizeSubjectHint(subjectCode) == canonHint ||
		canonicalizeSubjectHint(subjectZh) == canonHint ||
		canonicalizeSubjectHint(subjectEn) == canonHint {
		return true
	}
	return false
}

// matchKnowledgeNodeCandidate selects the best matching node from candidates with optional subject filtering
// and UTF-8 rune-count fuzzy guard (>= 2 runes).
func matchKnowledgeNodeCandidate(candidates []knowledgeNodeCandidate, knowledgePointName, subjectHint string) string {
	kp := strings.TrimSpace(knowledgePointName)
	if kp == "" {
		return ""
	}
	hint := strings.TrimSpace(subjectHint)
	filtered := candidates
	if hint != "" {
		filtered = make([]knowledgeNodeCandidate, 0, len(candidates))
		for _, c := range candidates {
			if matchesSubjectHint(hint, c.SubjectCode, c.SubjectZh, c.SubjectEn) {
				filtered = append(filtered, c)
			}
		}
		if len(filtered) == 0 {
			return ""
		}
	}

	// 1) Exact name_zh or case-insensitive name_en match
	for _, c := range filtered {
		if strings.TrimSpace(c.NameZh) == kp || strings.EqualFold(strings.TrimSpace(c.NameEn), kp) {
			return c.ID
		}
	}

	// 2) Normalized exact match, then rune-safe partial match
	normTarget := NormalizeKnowledgePointName(kp)
	if normTarget == "" {
		return ""
	}
	targetRunes := utf8.RuneCountInString(normTarget)

	var partialMatchID string
	for _, c := range filtered {
		normZh := NormalizeKnowledgePointName(c.NameZh)
		normEn := NormalizeKnowledgePointName(c.NameEn)
		if normZh == normTarget || normEn == normTarget {
			return c.ID
		}
		if partialMatchID == "" && targetRunes >= 2 {
			zhMatch := normZh != "" && utf8.RuneCountInString(normZh) >= 2 &&
				(strings.Contains(normTarget, normZh) || strings.Contains(normZh, normTarget))
			enMatch := normEn != "" && utf8.RuneCountInString(normEn) >= 2 &&
				(strings.Contains(normTarget, normEn) || strings.Contains(normEn, normTarget))
			if zhMatch || enMatch {
				partialMatchID = c.ID
			}
		}
	}
	return partialMatchID
}

// MasteryUpdateResult holds the updated BKT mastery state after recording an observation.
type MasteryUpdateResult struct {
	NodeID       string  `json:"nodeId"`
	NodeName     string  `json:"nodeName,omitempty"`
	PKnowBefore  float64 `json:"pKnowBefore,omitempty"`
	PKnow        float64 `json:"pKnow"`
	MasteryBand  string  `json:"masteryBand"`
	Attempts     int     `json:"attempts"`
	CorrectCount int     `json:"correctCount"`
}

// NormalizeKnowledgePointName normalizes a knowledge point label for fallback matching.
func NormalizeKnowledgePointName(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	lower := strings.ToLower(trimmed)
	replacer := strings.NewReplacer(
		" ", "",
		"\t", "",
		"\n", "",
		"（", "(",
		"）", ")",
		"：", ":",
		"，", ",",
		"。", "",
		"、", "",
		"·", "",
		"-", "",
		"_", "",
	)
	return replacer.Replace(lower)
}

// ExtractKnowledgePointsFromJSON parses a JSON string array of knowledge point tags.
func ExtractKnowledgePointsFromJSON(rawJSON string) []string {
	trimmed := strings.TrimSpace(rawJSON)
	if trimmed == "" || trimmed == "[]" || trimmed == "null" {
		return nil
	}
	var tags []string
	if err := json.Unmarshal([]byte(trimmed), &tags); err != nil {
		return nil
	}
	seen := make(map[string]struct{}, len(tags))
	out := make([]string, 0, len(tags))
	for _, tag := range tags {
		clean := strings.TrimSpace(tag)
		if clean == "" {
			continue
		}
		key := NormalizeKnowledgePointName(clean)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, clean)
	}
	return out
}

// PracticeSessionCorrectThreshold aligns non-mistake practice session BKT correctness with
// ScoreRatioToFSRSRating (fsrs.go) and ReviewMistake (rating >= FSRSRatingGood).
const PracticeSessionCorrectThreshold = 0.75

// ResolveKnowledgeNodeID finds a knowledge_nodes.id by prioritizing explicit nodeID,
// then subject-scoped exact name_zh/name_en match, then normalized/rune-safe fallback.
func ResolveKnowledgeNodeID(ctx context.Context, pool *pgxpool.Pool, nodeID, knowledgePointName string, subjectHints ...string) (string, error) {
	var subjectHint string
	for _, h := range subjectHints {
		if t := strings.TrimSpace(h); t != "" {
			subjectHint = t
			break
		}
	}
	return ResolveKnowledgeNodeIDWithContext(ctx, pool, KnowledgeNodeLookup{
		NodeID:             nodeID,
		KnowledgePointName: knowledgePointName,
		Subject:            subjectHint,
	})
}

// ResolveKnowledgeNodeIDWithContext resolves a knowledge_nodes.id with full textbook/chapter fallback:
// 1. Explicit NodeID
// 2. Subject-scoped exact name_zh / name_en match
// 3. Normalized & rune-safe partial match
// 4. ChapterID fallback match (knowledge_nodes.chapter_id = ChapterID)
// 5. Idempotent chapter-level node creation from textbook_chapters metadata (eliminating silent nil skips)
func ResolveKnowledgeNodeIDWithContext(ctx context.Context, pool *pgxpool.Pool, lookup KnowledgeNodeLookup) (string, error) {
	if pool == nil {
		return "", nil
	}
	trimmedID := strings.TrimSpace(lookup.NodeID)
	if trimmedID != "" {
		var found string
		err := pool.QueryRow(ctx, `SELECT id FROM knowledge_nodes WHERE id = $1 LIMIT 1`, trimmedID).Scan(&found)
		if err == nil && found != "" {
			return found, nil
		}
	}

	kp := strings.TrimSpace(lookup.KnowledgePointName)
	subjectHint := strings.TrimSpace(lookup.Subject)
	chapterID := strings.TrimSpace(lookup.ChapterID)
	textbookID := strings.TrimSpace(lookup.TextbookID)

	if kp != "" {
		// 1) Fast exact match (subject-scoped when subjectHint is provided)
		var exactID string
		if subjectHint == "" {
			err := pool.QueryRow(
				ctx,
				`SELECT id FROM knowledge_nodes
				 WHERE name_zh = $1 OR LOWER(name_en) = LOWER($1)
				 ORDER BY CASE WHEN $2 <> '' AND chapter_id = $2 THEN 0 WHEN $3 <> '' AND textbook_id = $3 THEN 1 ELSE 2 END, created_at ASC
				 LIMIT 1`,
				kp, chapterID, textbookID,
			).Scan(&exactID)
			if err == nil && exactID != "" {
				return exactID, nil
			}
		} else {
			canonSubj := canonicalizeSubjectHint(subjectHint)
			err := pool.QueryRow(
				ctx,
				`SELECT id FROM knowledge_nodes
				 WHERE (name_zh = $1 OR LOWER(name_en) = LOWER($1))
				   AND (
				     LOWER(subject_code) = LOWER($2)
				     OR LOWER(subject_code) = LOWER($3)
				     OR subject_zh = $2
				     OR LOWER(subject_en) = LOWER($2)
				   )
				 ORDER BY CASE WHEN $4 <> '' AND chapter_id = $4 THEN 0 WHEN $5 <> '' AND textbook_id = $5 THEN 1 ELSE 2 END, created_at ASC
				 LIMIT 1`,
				kp, subjectHint, canonSubj, chapterID, textbookID,
			).Scan(&exactID)
			if err == nil && exactID != "" {
				return exactID, nil
			}
		}

		// 2) Normalized name & rune-safe fallback (subject-scoped when subjectHint is provided)
		normTarget := NormalizeKnowledgePointName(kp)
		if normTarget != "" {
			rows, err := pool.Query(ctx, `SELECT id, subject_code, subject_zh, subject_en, name_zh, name_en FROM knowledge_nodes`)
			if err != nil {
				return "", err
			}
			candidates := make([]knowledgeNodeCandidate, 0, 64)
			for rows.Next() {
				var c knowledgeNodeCandidate
				if rows.Scan(&c.ID, &c.SubjectCode, &c.SubjectZh, &c.SubjectEn, &c.NameZh, &c.NameEn) != nil {
					continue
				}
				candidates = append(candidates, c)
			}
			rows.Close()
			if matched := matchKnowledgeNodeCandidate(candidates, kp, subjectHint); matched != "" {
				return matched, nil
			}
		}
	}

	// 3) Fallback by chapter_id: reuse existing primary node bound to this chapter
	if chapterID != "" {
		var chNodeID string
		err := pool.QueryRow(
			ctx,
			`SELECT id FROM knowledge_nodes
			 WHERE chapter_id = $1
			 ORDER BY CASE WHEN id = 'kn_' || $1 THEN 0 ELSE 1 END, created_at ASC
			 LIMIT 1`,
			chapterID,
		).Scan(&chNodeID)
		if err == nil && chNodeID != "" {
			return chNodeID, nil
		}

		// 4) Idempotent chapter-level auto-create from textbook_chapters + textbooks metadata
		var (
			tbID, subjCode, subjZh, subjEn, stage, chTitleZh, chTitleEn, chObjectives, tbTitleZh string
			gradeLevel                                                                            int
		)
		metaErr := pool.QueryRow(
			ctx,
			`SELECT tc.textbook_id, tb.subject_code, tb.subject_zh, tb.subject_en, tb.stage, tb.grade_level,
			        tc.title_zh, tc.title_en, COALESCE(tc.learning_objectives, ''), tb.title_zh
			 FROM textbook_chapters tc
			 JOIN textbooks tb ON tb.id = tc.textbook_id
			 WHERE tc.id = $1
			 LIMIT 1`,
			chapterID,
		).Scan(&tbID, &subjCode, &subjZh, &subjEn, &stage, &gradeLevel, &chTitleZh, &chTitleEn, &chObjectives, &tbTitleZh)
		if metaErr == nil && tbID != "" {
			autoNodeID := "kn_" + chapterID
			desc := strings.TrimSpace(chObjectives)
			if desc == "" {
				desc = tbTitleZh + " · " + chTitleZh
			}
			if _, insErr := pool.Exec(
				ctx,
				`INSERT INTO knowledge_nodes (
				   id, subject_code, subject_zh, subject_en, name_zh, name_en,
				   stage, grade_level, textbook_id, chapter_id, difficulty, description
				 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'medium', $11)
				 ON CONFLICT (id) DO NOTHING`,
				autoNodeID, subjCode, subjZh, subjEn, chTitleZh, chTitleEn,
				stage, gradeLevel, tbID, chapterID, desc,
			); insErr == nil {
				return autoNodeID, nil
			}
		}
	}

	// 5) Optional textbook-level fallback when textbookID is provided without chapterID
	if textbookID != "" && kp != "" {
		var tbNodeID string
		err := pool.QueryRow(
			ctx,
			`SELECT id FROM knowledge_nodes
			 WHERE textbook_id = $1
			 ORDER BY created_at ASC
			 LIMIT 1`,
			textbookID,
		).Scan(&tbNodeID)
		if err == nil && tbNodeID != "" {
			return tbNodeID, nil
		}
	}

	return "", nil
}

// RecordKnowledgeObservation updates student_knowledge_mastery for a single observation.
// When in.IdempotencyKey is non-empty, duplicate observations for the same (idempotencyKey, nodeID)
// are safely ignored and the existing mastery snapshot is returned without incrementing attempts.
// Returns (nil, nil) if no matching knowledge node is found.
func RecordKnowledgeObservation(ctx context.Context, pool *pgxpool.Pool, in KnowledgeObservationInput) (*MasteryUpdateResult, error) {
	if pool == nil || strings.TrimSpace(in.StudentID) == "" || strings.TrimSpace(in.SchoolID) == "" {
		return nil, nil
	}
	nodeID, err := ResolveKnowledgeNodeIDWithContext(ctx, pool, KnowledgeNodeLookup{
		NodeID:             in.NodeID,
		KnowledgePointName: in.KnowledgePointName,
		Subject:            in.Subject,
		TextbookID:         in.TextbookID,
		ChapterID:          in.ChapterID,
	})
	if err != nil {
		return nil, err
	}
	if nodeID == "" {
		return nil, nil
	}

	var nodeName string
	_ = pool.QueryRow(ctx, `SELECT name_zh FROM knowledge_nodes WHERE id = $1 LIMIT 1`, nodeID).Scan(&nodeName)

	trimmedKey := strings.TrimSpace(in.IdempotencyKey)
	if trimmedKey != "" {
		dedupKey := fmt.Sprintf("%s:%s", trimmedKey, nodeID)
		var result *MasteryUpdateResult
		if err := repository.WithTx(ctx, pool, func(tx pgx.Tx) error {
			tag, insErr := tx.Exec(
				ctx,
				`INSERT INTO bkt_observation_idempotency (
				   id, idempotency_key, school_id, student_user_id, node_id, source, is_correct
				 ) VALUES ($1, $2, $3, $4, $5, $6, $7)
				 ON CONFLICT (idempotency_key) DO NOTHING`,
				auth.NewID("bktid", 10), dedupKey, in.SchoolID, in.StudentID, nodeID, strings.TrimSpace(in.Source), in.IsCorrect,
			)
			if insErr != nil {
				return insErr
			}
			if tag.RowsAffected() == 0 {
				// Duplicate observation: return current snapshot without modifying BKT state.
				existing := CreateInitialBKTState()
				if scanErr := tx.QueryRow(
					ctx,
					`SELECT p_know, p_init, p_transit, p_guess, p_slip, attempts, correct_count
					 FROM student_knowledge_mastery
					 WHERE student_user_id = $1 AND node_id = $2
					 LIMIT 1`,
					in.StudentID, nodeID,
				).Scan(&existing.PKnow, &existing.PInit, &existing.PTransit, &existing.PGuess, &existing.PSlip, &existing.Attempts, &existing.CorrectCount); scanErr != nil {
					return nil
				}
				result = &MasteryUpdateResult{
					NodeID:       nodeID,
					NodeName:     nodeName,
					PKnowBefore:  existing.PKnow,
					PKnow:        existing.PKnow,
					MasteryBand:  ClassifyMasteryBand(existing.PKnow),
					Attempts:     existing.Attempts,
					CorrectCount: existing.CorrectCount,
				}
				return nil
			}

			state := CreateInitialBKTState()
			_ = tx.QueryRow(
				ctx,
				`SELECT p_know, p_init, p_transit, p_guess, p_slip, attempts, correct_count
				 FROM student_knowledge_mastery
				 WHERE student_user_id = $1 AND node_id = $2
				 LIMIT 1`,
				in.StudentID, nodeID,
			).Scan(&state.PKnow, &state.PInit, &state.PTransit, &state.PGuess, &state.PSlip, &state.Attempts, &state.CorrectCount)

			pKnowBefore := state.PKnow
			next := UpdateBKTMastery(state, in.IsCorrect)
			now := time.Now().UTC()
			if _, err := tx.Exec(
				ctx,
				`INSERT INTO student_knowledge_mastery (
				   id, school_id, student_user_id, node_id, p_know, p_init, p_transit, p_guess, p_slip,
				   attempts, correct_count, last_event_at, updated_at
				 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)
				 ON CONFLICT (student_user_id, node_id) DO UPDATE SET
				   p_know = EXCLUDED.p_know,
				   attempts = EXCLUDED.attempts,
				   correct_count = EXCLUDED.correct_count,
				   last_event_at = EXCLUDED.last_event_at,
				   updated_at = EXCLUDED.updated_at`,
				auth.NewID("skm", 10), in.SchoolID, in.StudentID, nodeID,
				next.PKnow, next.PInit, next.PTransit, next.PGuess, next.PSlip,
				next.Attempts, next.CorrectCount, now,
			); err != nil {
				return err
			}
			result = &MasteryUpdateResult{
				NodeID:       nodeID,
				NodeName:     nodeName,
				PKnowBefore:  pKnowBefore,
				PKnow:        next.PKnow,
				MasteryBand:  ClassifyMasteryBand(next.PKnow),
				Attempts:     next.Attempts,
				CorrectCount: next.CorrectCount,
			}
			return nil
		}); err != nil {
			return nil, err
		}
		return result, nil
	}

	state := CreateInitialBKTState()
	_ = pool.QueryRow(
		ctx,
		`SELECT p_know, p_init, p_transit, p_guess, p_slip, attempts, correct_count
		 FROM student_knowledge_mastery
		 WHERE student_user_id = $1 AND node_id = $2
		 LIMIT 1`,
		in.StudentID, nodeID,
	).Scan(&state.PKnow, &state.PInit, &state.PTransit, &state.PGuess, &state.PSlip, &state.Attempts, &state.CorrectCount)

	pKnowBefore := state.PKnow
	next := UpdateBKTMastery(state, in.IsCorrect)
	now := time.Now().UTC()
	_, err = pool.Exec(
		ctx,
		`INSERT INTO student_knowledge_mastery (
		   id, school_id, student_user_id, node_id, p_know, p_init, p_transit, p_guess, p_slip,
		   attempts, correct_count, last_event_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)
		 ON CONFLICT (student_user_id, node_id) DO UPDATE SET
		   p_know = EXCLUDED.p_know,
		   attempts = EXCLUDED.attempts,
		   correct_count = EXCLUDED.correct_count,
		   last_event_at = EXCLUDED.last_event_at,
		   updated_at = EXCLUDED.updated_at`,
		auth.NewID("skm", 10), in.SchoolID, in.StudentID, nodeID,
		next.PKnow, next.PInit, next.PTransit, next.PGuess, next.PSlip,
		next.Attempts, next.CorrectCount, now,
	)
	if err != nil {
		return nil, err
	}
	return &MasteryUpdateResult{
		NodeID:       nodeID,
		NodeName:     nodeName,
		PKnowBefore:  pKnowBefore,
		PKnow:        next.PKnow,
		MasteryBand:  ClassifyMasteryBand(next.PKnow),
		Attempts:     next.Attempts,
		CorrectCount: next.CorrectCount,
	}, nil
}

// RecordKnowledgeObservationsBestEffort records a batch of observations without failing the caller.
func RecordKnowledgeObservationsBestEffort(ctx context.Context, pool *pgxpool.Pool, observations []KnowledgeObservationInput, source string) {
	if pool == nil || len(observations) == 0 {
		return
	}
	for _, obs := range observations {
		if strings.TrimSpace(obs.Source) == "" {
			obs.Source = source
		}
		if _, err := RecordKnowledgeObservation(ctx, pool, obs); err != nil {
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "bkt_observation_write_failed",
				slog.String("source", source),
				slog.String("student_id", obs.StudentID),
				slog.String("node_id", obs.NodeID),
				slog.String("knowledge_point", obs.KnowledgePointName),
				slog.String("error", err.Error()),
			)
		}
	}
}

func stripMathDelimiters(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "$$")
	s = strings.TrimSuffix(s, "$$")
	s = strings.TrimPrefix(s, `\(`)
	s = strings.TrimSuffix(s, `\)`)
	s = strings.TrimPrefix(s, `\[`)
	s = strings.TrimSuffix(s, `\]`)
	return strings.Trim(s, "$ ")
}

func parseSimpleNumericValue(raw string) (float64, bool) {
	s := strings.ReplaceAll(strings.TrimSpace(raw), " ", "")
	if s == "" {
		return 0, false
	}
	// Handle simple LaTeX \frac{a}{b}
	if strings.HasPrefix(s, `\frac{`) && strings.HasSuffix(s, "}") {
		inner := strings.TrimPrefix(s, `\frac{`)
		if sep := strings.Index(inner, "}{"); sep > 0 {
			numStr := inner[:sep]
			denStr := strings.TrimSuffix(inner[sep+2:], "}")
			if !strings.ContainsAny(numStr+denStr, "{}") {
				num, err1 := strconv.ParseFloat(numStr, 64)
				den, err2 := strconv.ParseFloat(denStr, 64)
				if err1 == nil && err2 == nil && den != 0 && !math.IsNaN(num) && !math.IsInf(num, 0) && !math.IsNaN(den) && !math.IsInf(den, 0) {
					return num / den, true
				}
			}
		}
	}
	// Handle simple fraction a/b
	if strings.Count(s, "/") == 1 {
		parts := strings.SplitN(s, "/", 2)
		num, err1 := strconv.ParseFloat(parts[0], 64)
		den, err2 := strconv.ParseFloat(parts[1], 64)
		if err1 == nil && err2 == nil && den != 0 && !math.IsNaN(num) && !math.IsInf(num, 0) && !math.IsNaN(den) && !math.IsInf(den, 0) {
			return num / den, true
		}
	}
	val, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(val) || math.IsInf(val, 0) {
		return 0, false
	}
	return val, true
}

// GradeOERQuestionAnswer evaluates a student's answer for an OER question (single-choice, multi-choice, or formula/text).
// The symbolicMatched parameter is retained solely for signature compatibility and is intentionally ignored on the server.
func GradeOERQuestionAnswer(studentAnswer, answerKey string, options []string, symbolicMatched *bool) bool {
	_ = symbolicMatched
	ans := strings.TrimSpace(studentAnswer)
	ref := strings.TrimSpace(answerKey)
	if ans == "" || ref == "" {
		return false
	}

	// Choice questions (with options)
	if len(options) > 0 {
		// Detect multi-choice answer keys like "A,C" or "A, B"
		if strings.ContainsAny(ref, ",，;；") {
			return GradeObjectiveAssignmentQuestion(ans, AssignmentQuestion{
				Type:          "multiple_choice",
				AllowMultiple: true,
				AnswerKey:     ref,
				Options:       options,
			})
		}
		return GradeMultipleChoiceAnswer(ans, ref, options)
	}

	// Open-ended / math formula questions: server-side normalized comparison only
	if normalizeAnswerForCheck(ans) == normalizeAnswerForCheck(ref) {
		return true
	}
	// Strip surrounding math delimiters ($ / $$ / \( / \)) for LaTeX comparison
	cleanAns := stripMathDelimiters(ans)
	cleanRef := stripMathDelimiters(ref)
	if cleanAns != "" && cleanRef != "" && normalizeAnswerForCheck(cleanAns) == normalizeAnswerForCheck(cleanRef) {
		return true
	}
	// Controlled server-side numeric / simple fraction equivalence (e.g., "0.5" == "1/2" == "\frac{1}{2}")
	if vAns, ok1 := parseSimpleNumericValue(cleanAns); ok1 {
		if vRef, ok2 := parseSimpleNumericValue(cleanRef); ok2 {
			if math.Abs(vAns-vRef) <= 1e-9 {
				return true
			}
		}
	}
	return false
}
