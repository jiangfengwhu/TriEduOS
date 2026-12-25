package service

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// KnowledgeObservationInput describes a single student performance observation for BKT mastery update.
type KnowledgeObservationInput struct {
	StudentID          string
	SchoolID           string
	NodeID             string
	KnowledgePointName string
	IsCorrect          bool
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

// ResolveKnowledgeNodeID finds a knowledge_nodes.id by prioritizing explicit nodeID,
// then exact name_zh/name_en match, then normalized name fallback.
func ResolveKnowledgeNodeID(ctx context.Context, pool *pgxpool.Pool, nodeID, knowledgePointName string) (string, error) {
	if pool == nil {
		return "", nil
	}
	trimmedID := strings.TrimSpace(nodeID)
	if trimmedID != "" {
		var found string
		err := pool.QueryRow(ctx, `SELECT id FROM knowledge_nodes WHERE id = $1 LIMIT 1`, trimmedID).Scan(&found)
		if err == nil && found != "" {
			return found, nil
		}
	}

	kp := strings.TrimSpace(knowledgePointName)
	if kp == "" {
		return "", nil
	}

	// 1) Exact match (case-insensitive on English name)
	var exactID string
	err := pool.QueryRow(
		ctx,
		`SELECT id FROM knowledge_nodes
		 WHERE name_zh = $1 OR LOWER(name_en) = LOWER($1)
		 LIMIT 1`,
		kp,
	).Scan(&exactID)
	if err == nil && exactID != "" {
		return exactID, nil
	}

	// 2) Normalized name fallback
	normTarget := NormalizeKnowledgePointName(kp)
	if normTarget == "" {
		return "", nil
	}
	rows, err := pool.Query(ctx, `SELECT id, name_zh, name_en FROM knowledge_nodes`)
	if err != nil {
		return "", err
	}
	defer rows.Close()

	var partialMatchID string
	for rows.Next() {
		var id, nameZh, nameEn string
		if rows.Scan(&id, &nameZh, &nameEn) != nil {
			continue
		}
		normZh := NormalizeKnowledgePointName(nameZh)
		normEn := NormalizeKnowledgePointName(nameEn)
		if normZh == normTarget || normEn == normTarget {
			return id, nil
		}
		if partialMatchID == "" && len(normTarget) >= 2 {
			if (normZh != "" && (strings.Contains(normTarget, normZh) || strings.Contains(normZh, normTarget))) ||
				(normEn != "" && (strings.Contains(normTarget, normEn) || strings.Contains(normEn, normTarget))) {
				partialMatchID = id
			}
		}
	}
	return partialMatchID, nil
}

// RecordKnowledgeObservation updates student_knowledge_mastery for a single observation.
// Returns (nil, nil) if no matching knowledge node is found.
func RecordKnowledgeObservation(ctx context.Context, pool *pgxpool.Pool, in KnowledgeObservationInput) (*MasteryUpdateResult, error) {
	if pool == nil || strings.TrimSpace(in.StudentID) == "" || strings.TrimSpace(in.SchoolID) == "" {
		return nil, nil
	}
	nodeID, err := ResolveKnowledgeNodeID(ctx, pool, in.NodeID, in.KnowledgePointName)
	if err != nil {
		return nil, err
	}
	if nodeID == "" {
		return nil, nil
	}

	var nodeName string
	_ = pool.QueryRow(ctx, `SELECT name_zh FROM knowledge_nodes WHERE id = $1 LIMIT 1`, nodeID).Scan(&nodeName)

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

// GradeOERQuestionAnswer evaluates a student's answer for an OER question (single-choice, multi-choice, or formula/text).
func GradeOERQuestionAnswer(studentAnswer, answerKey string, options []string, symbolicMatched *bool) bool {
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

	// Open-ended / math formula questions
	if normalizeAnswerForCheck(ans) == normalizeAnswerForCheck(ref) {
		return true
	}
	// Strip surrounding $ delimiters for LaTeX comparison
	cleanAns := strings.Trim(ans, "$ ")
	cleanRef := strings.Trim(ref, "$ ")
	if cleanAns != "" && normalizeAnswerForCheck(cleanAns) == normalizeAnswerForCheck(cleanRef) {
		return true
	}
	// Accept client-verified symbolic equivalence for formula questions when answer is non-empty
	if symbolicMatched != nil && *symbolicMatched {
		return true
	}
	return false
}
