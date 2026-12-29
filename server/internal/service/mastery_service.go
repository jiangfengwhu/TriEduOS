package service

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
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

type resolvedKnowledgeNode struct {
	ID     string
	NameZh string
}

const defaultBKTObservationBatchSize = 250

func isKnownCanonicalSubject(code string) bool {
	switch code {
	case "math", "physics", "chemistry", "biology", "english", "chinese", "history", "geography", "politics":
		return true
	default:
		return false
	}
}

// buildFuzzyCandidateSubjectScope derives subject-level SQL filter parameters for fuzzy candidate loading.
// If any hint is empty, scoped is false so unscoped lookups can still match across all subjects.
func buildFuzzyCandidateSubjectScope(subjectHints []string) (scoped bool, lowerSubjects []string, rawSubjects []string, allCanonical bool) {
	if len(subjectHints) == 0 {
		return false, nil, nil, false
	}
	lowerSeen := make(map[string]struct{}, len(subjectHints)*2)
	rawSeen := make(map[string]struct{}, len(subjectHints))
	allCanonical = true
	for _, raw := range subjectHints {
		h := strings.TrimSpace(raw)
		if h == "" {
			return false, nil, nil, false
		}
		canon := canonicalizeSubjectHint(h)
		if !isKnownCanonicalSubject(canon) {
			allCanonical = false
		}
		if canon != "" {
			if _, ok := lowerSeen[canon]; !ok {
				lowerSeen[canon] = struct{}{}
				lowerSubjects = append(lowerSubjects, canon)
			}
		}
		lh := strings.ToLower(h)
		if _, ok := lowerSeen[lh]; !ok {
			lowerSeen[lh] = struct{}{}
			lowerSubjects = append(lowerSubjects, lh)
		}
		if _, ok := rawSeen[h]; !ok {
			rawSeen[h] = struct{}{}
			rawSubjects = append(rawSubjects, h)
		}
	}
	if len(lowerSubjects) == 0 && len(rawSubjects) == 0 {
		return false, nil, nil, false
	}
	slices.Sort(lowerSubjects)
	slices.Sort(rawSubjects)
	return true, lowerSubjects, rawSubjects, allCanonical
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

// matchKnowledgeNodeCandidate selects the best matching node ID from candidates with optional subject filtering
// and UTF-8 rune-count fuzzy guard (>= 2 runes).
func matchKnowledgeNodeCandidate(candidates []knowledgeNodeCandidate, knowledgePointName, subjectHint string) string {
	return matchKnowledgeNodeCandidateWithName(candidates, knowledgePointName, subjectHint).ID
}

// matchKnowledgeNodeCandidateWithName selects the best matching node (ID + NameZh) from candidates
// with optional subject filtering and UTF-8 rune-count fuzzy guard (>= 2 runes).
func matchKnowledgeNodeCandidateWithName(candidates []knowledgeNodeCandidate, knowledgePointName, subjectHint string) resolvedKnowledgeNode {
	kp := strings.TrimSpace(knowledgePointName)
	if kp == "" {
		return resolvedKnowledgeNode{}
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
			return resolvedKnowledgeNode{}
		}
	}

	// 1) Exact name_zh or case-insensitive name_en match
	for _, c := range filtered {
		if strings.TrimSpace(c.NameZh) == kp || strings.EqualFold(strings.TrimSpace(c.NameEn), kp) {
			return resolvedKnowledgeNode{ID: c.ID, NameZh: c.NameZh}
		}
	}

	// 2) Normalized exact match, then rune-safe partial match
	normTarget := NormalizeKnowledgePointName(kp)
	if normTarget == "" {
		return resolvedKnowledgeNode{}
	}
	targetRunes := utf8.RuneCountInString(normTarget)

	var partialMatch resolvedKnowledgeNode
	for _, c := range filtered {
		normZh := NormalizeKnowledgePointName(c.NameZh)
		normEn := NormalizeKnowledgePointName(c.NameEn)
		if normZh == normTarget || normEn == normTarget {
			return resolvedKnowledgeNode{ID: c.ID, NameZh: c.NameZh}
		}
		if partialMatch.ID == "" && targetRunes >= 2 {
			zhMatch := normZh != "" && utf8.RuneCountInString(normZh) >= 2 &&
				(strings.Contains(normTarget, normZh) || strings.Contains(normZh, normTarget))
			enMatch := normEn != "" && utf8.RuneCountInString(normEn) >= 2 &&
				(strings.Contains(normTarget, normEn) || strings.Contains(normEn, normTarget))
			if zhMatch || enMatch {
				partialMatch = resolvedKnowledgeNode{ID: c.ID, NameZh: c.NameZh}
			}
		}
	}
	return partialMatch
}

// MasteryUpdateResult holds the updated BKT mastery state after recording an observation.
type MasteryUpdateResult struct {
	NodeID         string  `json:"nodeId"`
	NodeName       string  `json:"nodeName,omitempty"`
	PKnowBefore    float64 `json:"pKnowBefore,omitempty"`
	PKnow          float64 `json:"pKnow"`
	MasteryBand    string  `json:"masteryBand"`
	Attempts       int     `json:"attempts"`
	CorrectCount   int     `json:"correctCount"`
	AttemptsBefore int     `json:"-"`
	CorrectBefore  int     `json:"-"`
	DedupKey       string  `json:"-"`
	Deduplicated   bool    `json:"-"`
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
	resolved, err := resolveKnowledgeNodeWithContext(ctx, pool, lookup)
	if err != nil {
		return "", err
	}
	return resolved.ID, nil
}

type pgxQuerier interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func loadKnowledgeNodeCandidates(ctx context.Context, q pgxQuerier, subjectHints []string) ([]knowledgeNodeCandidate, error) {
	scoped, lowerSubjects, rawSubjects, allCanonical := buildFuzzyCandidateSubjectScope(subjectHints)
	var (
		rows pgx.Rows
		err  error
	)
	switch {
	case !scoped:
		rows, err = q.Query(ctx, `SELECT id, subject_code, subject_zh, subject_en, name_zh, name_en FROM knowledge_nodes`)
	case allCanonical:
		rows, err = q.Query(
			ctx,
			`SELECT id, subject_code, subject_zh, subject_en, name_zh, name_en
			 FROM knowledge_nodes
			 WHERE subject_code = ANY($1::text[])`,
			lowerSubjects,
		)
	default:
		rows, err = q.Query(
			ctx,
			`SELECT id, subject_code, subject_zh, subject_en, name_zh, name_en
			 FROM knowledge_nodes
			 WHERE LOWER(subject_code) = ANY($1::text[])
			    OR subject_zh = ANY($2::text[])
			    OR LOWER(subject_en) = ANY($1::text[])`,
			lowerSubjects, rawSubjects,
		)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	candidates := make([]knowledgeNodeCandidate, 0, 64)
	for rows.Next() {
		var c knowledgeNodeCandidate
		if rows.Scan(&c.ID, &c.SubjectCode, &c.SubjectZh, &c.SubjectEn, &c.NameZh, &c.NameEn) != nil {
			continue
		}
		candidates = append(candidates, c)
	}
	return candidates, rows.Err()
}

func resolveKnowledgeNodeWithContext(ctx context.Context, pool *pgxpool.Pool, lookup KnowledgeNodeLookup) (resolvedKnowledgeNode, error) {
	if pool == nil {
		return resolvedKnowledgeNode{}, nil
	}
	trimmedID := strings.TrimSpace(lookup.NodeID)
	if trimmedID != "" {
		var found resolvedKnowledgeNode
		err := pool.QueryRow(ctx, `SELECT id, name_zh FROM knowledge_nodes WHERE id = $1 LIMIT 1`, trimmedID).Scan(&found.ID, &found.NameZh)
		if err == nil && found.ID != "" {
			return found, nil
		}
	}

	kp := strings.TrimSpace(lookup.KnowledgePointName)
	subjectHint := strings.TrimSpace(lookup.Subject)
	chapterID := strings.TrimSpace(lookup.ChapterID)
	textbookID := strings.TrimSpace(lookup.TextbookID)

	if kp != "" {
		// 1) Fast exact match (subject-scoped when subjectHint is provided)
		var exact resolvedKnowledgeNode
		if subjectHint == "" {
			err := pool.QueryRow(
				ctx,
				`SELECT id, name_zh FROM knowledge_nodes
				 WHERE name_zh = $1 OR LOWER(name_en) = LOWER($1)
				 ORDER BY CASE WHEN $2 <> '' AND chapter_id = $2 THEN 0 WHEN $3 <> '' AND textbook_id = $3 THEN 1 ELSE 2 END, created_at ASC
				 LIMIT 1`,
				kp, chapterID, textbookID,
			).Scan(&exact.ID, &exact.NameZh)
			if err == nil && exact.ID != "" {
				return exact, nil
			}
		} else {
			canonSubj := canonicalizeSubjectHint(subjectHint)
			err := pool.QueryRow(
				ctx,
				`SELECT id, name_zh FROM knowledge_nodes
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
			).Scan(&exact.ID, &exact.NameZh)
			if err == nil && exact.ID != "" {
				return exact, nil
			}
		}

		// 2) Normalized name & rune-safe fallback (subject-scoped when subjectHint is provided)
		normTarget := NormalizeKnowledgePointName(kp)
		if normTarget != "" {
			var hints []string
			if subjectHint != "" {
				hints = []string{subjectHint}
			}
			candidates, err := loadKnowledgeNodeCandidates(ctx, pool, hints)
			if err != nil {
				return resolvedKnowledgeNode{}, err
			}
			if matched := matchKnowledgeNodeCandidateWithName(candidates, kp, subjectHint); matched.ID != "" {
				return matched, nil
			}
		}
	}

	// 3) Fallback by chapter_id: reuse existing primary node bound to this chapter
	if chapterID != "" {
		var chNode resolvedKnowledgeNode
		err := pool.QueryRow(
			ctx,
			`SELECT id, name_zh FROM knowledge_nodes
			 WHERE chapter_id = $1
			 ORDER BY CASE WHEN id = 'kn_' || $1 THEN 0 ELSE 1 END, created_at ASC
			 LIMIT 1`,
			chapterID,
		).Scan(&chNode.ID, &chNode.NameZh)
		if err == nil && chNode.ID != "" {
			return chNode, nil
		}

		// 4) Idempotent chapter-level auto-create from textbook_chapters + textbooks metadata
		var (
			tbID, subjCode, subjZh, subjEn, stage, chTitleZh, chTitleEn, chObjectives, tbTitleZh string
			gradeLevel                                                                           int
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
				return resolvedKnowledgeNode{ID: autoNodeID, NameZh: chTitleZh}, nil
			}
		}
	}

	// 5) Optional textbook-level fallback when textbookID is provided without chapterID
	if textbookID != "" && kp != "" {
		var tbNode resolvedKnowledgeNode
		err := pool.QueryRow(
			ctx,
			`SELECT id, name_zh FROM knowledge_nodes
			 WHERE textbook_id = $1
			 ORDER BY created_at ASC
			 LIMIT 1`,
			textbookID,
		).Scan(&tbNode.ID, &tbNode.NameZh)
		if err == nil && tbNode.ID != "" {
			return tbNode, nil
		}
	}

	return resolvedKnowledgeNode{}, nil
}

type exactKnowledgeNodeRow struct {
	ID          string
	SubjectCode string
	SubjectZh   string
	SubjectEn   string
	NameZh      string
	NameEn      string
	ChapterID   string
	TextbookID  string
}

func matchesExactSubjectScope(subjectHint, canonSubj, subjectCode, subjectZh, subjectEn string) bool {
	if subjectHint == "" {
		return true
	}
	return strings.EqualFold(subjectCode, subjectHint) ||
		strings.EqualFold(subjectCode, canonSubj) ||
		subjectZh == subjectHint ||
		strings.EqualFold(subjectEn, subjectHint)
}

// resolveKnowledgeNodesBatch resolves a slice of KnowledgeNodeLookup in batched phases,
// deduplicating identical lookups and loading fuzzy fallback candidates at most once per batch.
func resolveKnowledgeNodesBatch(ctx context.Context, q pgxQuerier, lookups []KnowledgeNodeLookup) ([]resolvedKnowledgeNode, error) {
	if q == nil || len(lookups) == 0 {
		return make([]resolvedKnowledgeNode, len(lookups)), nil
	}

	uniqueKeyToIdx := make(map[KnowledgeNodeLookup]int, len(lookups))
	uniqueLookups := make([]KnowledgeNodeLookup, 0, len(lookups))
	lookupToUnique := make([]int, len(lookups))

	for i, l := range lookups {
		norm := KnowledgeNodeLookup{
			NodeID:             strings.TrimSpace(l.NodeID),
			KnowledgePointName: strings.TrimSpace(l.KnowledgePointName),
			Subject:            strings.TrimSpace(l.Subject),
			TextbookID:         strings.TrimSpace(l.TextbookID),
			ChapterID:          strings.TrimSpace(l.ChapterID),
		}
		if idx, exists := uniqueKeyToIdx[norm]; exists {
			lookupToUnique[i] = idx
			continue
		}
		idx := len(uniqueLookups)
		uniqueKeyToIdx[norm] = idx
		uniqueLookups = append(uniqueLookups, norm)
		lookupToUnique[i] = idx
	}

	resolved := make([]resolvedKnowledgeNode, len(uniqueLookups))

	// Phase 1: Explicit NodeID batch lookup
	explicitIDSet := make(map[string]struct{})
	explicitIDs := make([]string, 0)
	for _, l := range uniqueLookups {
		if l.NodeID != "" {
			if _, ok := explicitIDSet[l.NodeID]; !ok {
				explicitIDSet[l.NodeID] = struct{}{}
				explicitIDs = append(explicitIDs, l.NodeID)
			}
		}
	}
	if len(explicitIDs) > 0 {
		rows, err := q.Query(ctx, `SELECT id, name_zh FROM knowledge_nodes WHERE id = ANY($1::text[])`, explicitIDs)
		if err != nil {
			return nil, err
		}
		byID := make(map[string]resolvedKnowledgeNode, len(explicitIDs))
		for rows.Next() {
			var r resolvedKnowledgeNode
			if rows.Scan(&r.ID, &r.NameZh) == nil && r.ID != "" {
				byID[r.ID] = r
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
		for idx, l := range uniqueLookups {
			if l.NodeID != "" {
				if r, ok := byID[l.NodeID]; ok {
					resolved[idx] = r
				}
			}
		}
	}

	// Phase 2: Exact name_zh / LOWER(name_en) batch lookup (uses idx_knowledge_nodes_name_zh & idx_knowledge_nodes_lower_name_en)
	exactZhSet := make(map[string]struct{})
	exactLowerEnSet := make(map[string]struct{})
	exactZh := make([]string, 0)
	exactLowerEn := make([]string, 0)
	for idx, l := range uniqueLookups {
		if resolved[idx].ID != "" || l.KnowledgePointName == "" {
			continue
		}
		if _, ok := exactZhSet[l.KnowledgePointName]; !ok {
			exactZhSet[l.KnowledgePointName] = struct{}{}
			exactZh = append(exactZh, l.KnowledgePointName)
		}
		lowerKP := strings.ToLower(l.KnowledgePointName)
		if _, ok := exactLowerEnSet[lowerKP]; !ok {
			exactLowerEnSet[lowerKP] = struct{}{}
			exactLowerEn = append(exactLowerEn, lowerKP)
		}
	}
	if len(exactZh) > 0 || len(exactLowerEn) > 0 {
		rows, err := q.Query(
			ctx,
			`SELECT id, subject_code, subject_zh, subject_en, name_zh, name_en, COALESCE(chapter_id, ''), COALESCE(textbook_id, '')
			 FROM knowledge_nodes
			 WHERE name_zh = ANY($1::text[]) OR LOWER(name_en) = ANY($2::text[])
			 ORDER BY created_at ASC`,
			exactZh, exactLowerEn,
		)
		if err != nil {
			return nil, err
		}
		byZh := make(map[string][]exactKnowledgeNodeRow)
		byLowerEn := make(map[string][]exactKnowledgeNodeRow)
		for rows.Next() {
			var row exactKnowledgeNodeRow
			if rows.Scan(&row.ID, &row.SubjectCode, &row.SubjectZh, &row.SubjectEn, &row.NameZh, &row.NameEn, &row.ChapterID, &row.TextbookID) != nil {
				continue
			}
			if row.NameZh != "" {
				byZh[row.NameZh] = append(byZh[row.NameZh], row)
			}
			if row.NameEn != "" {
				le := strings.ToLower(row.NameEn)
				byLowerEn[le] = append(byLowerEn[le], row)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()

		for idx, l := range uniqueLookups {
			if resolved[idx].ID != "" || l.KnowledgePointName == "" {
				continue
			}
			canonSubj := canonicalizeSubjectHint(l.Subject)
			candidates := make([]exactKnowledgeNodeRow, 0, len(byZh[l.KnowledgePointName])+len(byLowerEn[strings.ToLower(l.KnowledgePointName)]))
			candidates = append(candidates, byZh[l.KnowledgePointName]...)
			seenRowIDs := make(map[string]struct{}, len(candidates))
			for _, c := range candidates {
				seenRowIDs[c.ID] = struct{}{}
			}
			for _, c := range byLowerEn[strings.ToLower(l.KnowledgePointName)] {
				if _, dup := seenRowIDs[c.ID]; !dup {
					candidates = append(candidates, c)
				}
			}

			bestPrio := 3
			var best resolvedKnowledgeNode
			for _, c := range candidates {
				if !matchesExactSubjectScope(l.Subject, canonSubj, c.SubjectCode, c.SubjectZh, c.SubjectEn) {
					continue
				}
				prio := 2
				if l.ChapterID != "" && c.ChapterID == l.ChapterID {
					prio = 0
				} else if l.TextbookID != "" && c.TextbookID == l.TextbookID {
					prio = 1
				}
				if prio < bestPrio {
					bestPrio = prio
					best = resolvedKnowledgeNode{ID: c.ID, NameZh: c.NameZh}
					if prio == 0 {
						break
					}
				}
			}
			if best.ID != "" {
				resolved[idx] = best
			}
		}
	}

	// Phase 3: Normalized & rune-safe fuzzy fallback (candidates loaded AT MOST ONCE per batch, narrowed by subject hints)
	fuzzyIndices := make([]int, 0)
	fuzzyHints := make([]string, 0)
	for idx, l := range uniqueLookups {
		if resolved[idx].ID != "" || l.KnowledgePointName == "" {
			continue
		}
		if NormalizeKnowledgePointName(l.KnowledgePointName) == "" {
			continue
		}
		fuzzyIndices = append(fuzzyIndices, idx)
		fuzzyHints = append(fuzzyHints, l.Subject)
	}
	if len(fuzzyIndices) > 0 {
		candidates, err := loadKnowledgeNodeCandidates(ctx, q, fuzzyHints)
		if err != nil {
			return nil, err
		}
		for _, idx := range fuzzyIndices {
			l := uniqueLookups[idx]
			if matched := matchKnowledgeNodeCandidateWithName(candidates, l.KnowledgePointName, l.Subject); matched.ID != "" {
				resolved[idx] = matched
			}
		}
	}

	// Phase 4: Chapter fallback (uses idx_knowledge_nodes_chapter_id) + batched idempotent chapter auto-create
	chapterIDSet := make(map[string]struct{})
	chapterIDs := make([]string, 0)
	for idx, l := range uniqueLookups {
		if resolved[idx].ID != "" || l.ChapterID == "" {
			continue
		}
		if _, ok := chapterIDSet[l.ChapterID]; !ok {
			chapterIDSet[l.ChapterID] = struct{}{}
			chapterIDs = append(chapterIDs, l.ChapterID)
		}
	}
	if len(chapterIDs) > 0 {
		rows, err := q.Query(
			ctx,
			`SELECT id, name_zh, chapter_id
			 FROM knowledge_nodes
			 WHERE chapter_id = ANY($1::text[])
			 ORDER BY CASE WHEN id = 'kn_' || chapter_id THEN 0 ELSE 1 END, created_at ASC`,
			chapterIDs,
		)
		if err != nil {
			return nil, err
		}
		byChapter := make(map[string]resolvedKnowledgeNode, len(chapterIDs))
		for rows.Next() {
			var r resolvedKnowledgeNode
			var chID string
			if rows.Scan(&r.ID, &r.NameZh, &chID) == nil && r.ID != "" {
				if _, exists := byChapter[chID]; !exists {
					byChapter[chID] = r
				}
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()

		missingChapters := make([]string, 0)
		for _, chID := range chapterIDs {
			if _, ok := byChapter[chID]; !ok {
				missingChapters = append(missingChapters, chID)
			}
		}
		if len(missingChapters) > 0 {
			metaRows, metaErr := q.Query(
				ctx,
				`SELECT tc.id, tc.textbook_id, tb.subject_code, tb.subject_zh, tb.subject_en, tb.stage, tb.grade_level,
				        tc.title_zh, tc.title_en, COALESCE(tc.learning_objectives, ''), tb.title_zh
				 FROM textbook_chapters tc
				 JOIN textbooks tb ON tb.id = tc.textbook_id
				 WHERE tc.id = ANY($1::text[])`,
				missingChapters,
			)
			if metaErr == nil {
				var (
					insIDs, insSubjCodes, insSubjZhs, insSubjEns, insNameZhs, insNameEns, insStages, insTbIDs, insChIDs, insDescs []string
					insGrades                                                                                                     []int
					createdByCh                                                                                                   = make(map[string]resolvedKnowledgeNode)
				)
				for metaRows.Next() {
					var (
						chID, tbID, subjCode, subjZh, subjEn, stage, chTitleZh, chTitleEn, chObjectives, tbTitleZh string
						gradeLevel                                                                                 int
					)
					if metaRows.Scan(&chID, &tbID, &subjCode, &subjZh, &subjEn, &stage, &gradeLevel, &chTitleZh, &chTitleEn, &chObjectives, &tbTitleZh) != nil || tbID == "" {
						continue
					}
					autoNodeID := "kn_" + chID
					desc := strings.TrimSpace(chObjectives)
					if desc == "" {
						desc = tbTitleZh + " · " + chTitleZh
					}
					insIDs = append(insIDs, autoNodeID)
					insSubjCodes = append(insSubjCodes, subjCode)
					insSubjZhs = append(insSubjZhs, subjZh)
					insSubjEns = append(insSubjEns, subjEn)
					insNameZhs = append(insNameZhs, chTitleZh)
					insNameEns = append(insNameEns, chTitleEn)
					insStages = append(insStages, stage)
					insGrades = append(insGrades, gradeLevel)
					insTbIDs = append(insTbIDs, tbID)
					insChIDs = append(insChIDs, chID)
					insDescs = append(insDescs, desc)
					createdByCh[chID] = resolvedKnowledgeNode{ID: autoNodeID, NameZh: chTitleZh}
				}
				metaRows.Close()
				if len(insIDs) > 0 {
					if _, insErr := q.Exec(
						ctx,
						`INSERT INTO knowledge_nodes (
						   id, subject_code, subject_zh, subject_en, name_zh, name_en,
						   stage, grade_level, textbook_id, chapter_id, difficulty, description
						 )
						 SELECT
						   u.id, u.subject_code, u.subject_zh, u.subject_en, u.name_zh, u.name_en,
						   u.stage, u.grade_level, u.textbook_id, u.chapter_id, 'medium', u.description
						 FROM UNNEST(
						   $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
						   $7::text[], $8::integer[], $9::text[], $10::text[], $11::text[]
						 ) AS u(id, subject_code, subject_zh, subject_en, name_zh, name_en, stage, grade_level, textbook_id, chapter_id, description)
						 ON CONFLICT (id) DO NOTHING`,
						insIDs, insSubjCodes, insSubjZhs, insSubjEns, insNameZhs, insNameEns,
						insStages, insGrades, insTbIDs, insChIDs, insDescs,
					); insErr == nil {
						maps.Copy(byChapter, createdByCh)
					}
				}
			}
		}

		for idx, l := range uniqueLookups {
			if resolved[idx].ID != "" || l.ChapterID == "" {
				continue
			}
			if r, ok := byChapter[l.ChapterID]; ok {
				resolved[idx] = r
			}
		}
	}

	// Phase 5: Optional textbook-level fallback when textbookID is provided with knowledge point name
	textbookIDSet := make(map[string]struct{})
	textbookIDs := make([]string, 0)
	for idx, l := range uniqueLookups {
		if resolved[idx].ID != "" || l.TextbookID == "" || l.KnowledgePointName == "" {
			continue
		}
		if _, ok := textbookIDSet[l.TextbookID]; !ok {
			textbookIDSet[l.TextbookID] = struct{}{}
			textbookIDs = append(textbookIDs, l.TextbookID)
		}
	}
	if len(textbookIDs) > 0 {
		rows, err := q.Query(
			ctx,
			`SELECT DISTINCT ON (textbook_id) textbook_id, id, name_zh
			 FROM knowledge_nodes
			 WHERE textbook_id = ANY($1::text[])
			 ORDER BY textbook_id, created_at ASC`,
			textbookIDs,
		)
		if err != nil {
			return nil, err
		}
		byTextbook := make(map[string]resolvedKnowledgeNode, len(textbookIDs))
		for rows.Next() {
			var tbID string
			var r resolvedKnowledgeNode
			if rows.Scan(&tbID, &r.ID, &r.NameZh) == nil && r.ID != "" {
				byTextbook[tbID] = r
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
		for idx, l := range uniqueLookups {
			if resolved[idx].ID != "" || l.TextbookID == "" || l.KnowledgePointName == "" {
				continue
			}
			if r, ok := byTextbook[l.TextbookID]; ok {
				resolved[idx] = r
			}
		}
	}

	out := make([]resolvedKnowledgeNode, len(lookups))
	for i := range lookups {
		out[i] = resolved[lookupToUnique[i]]
	}
	return out, nil
}

// RecordKnowledgeObservation updates student_knowledge_mastery for a single observation.
// When in.IdempotencyKey is non-empty, duplicate observations for the same (idempotencyKey, nodeID)
// are safely ignored and the existing mastery snapshot is returned without incrementing attempts.
// Returns (nil, nil) if no matching knowledge node is found.
func RecordKnowledgeObservation(ctx context.Context, pool *pgxpool.Pool, in KnowledgeObservationInput) (*MasteryUpdateResult, error) {
	if pool == nil || strings.TrimSpace(in.StudentID) == "" || strings.TrimSpace(in.SchoolID) == "" {
		return nil, nil
	}
	resolved, err := resolveKnowledgeNodeWithContext(ctx, pool, KnowledgeNodeLookup{
		NodeID:             in.NodeID,
		KnowledgePointName: in.KnowledgePointName,
		Subject:            in.Subject,
		TextbookID:         in.TextbookID,
		ChapterID:          in.ChapterID,
	})
	if err != nil {
		return nil, err
	}
	if resolved.ID == "" {
		return nil, nil
	}
	nodeID := resolved.ID
	nodeName := resolved.NameZh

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
					NodeID:         nodeID,
					NodeName:       nodeName,
					PKnowBefore:    existing.PKnow,
					PKnow:          existing.PKnow,
					MasteryBand:    ClassifyMasteryBand(existing.PKnow),
					Attempts:       existing.Attempts,
					CorrectCount:   existing.CorrectCount,
					AttemptsBefore: existing.Attempts,
					CorrectBefore:  existing.CorrectCount,
					DedupKey:       dedupKey,
					Deduplicated:   true,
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
			attemptsBefore := state.Attempts
			correctBefore := state.CorrectCount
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
				NodeID:         nodeID,
				NodeName:       nodeName,
				PKnowBefore:    pKnowBefore,
				PKnow:          next.PKnow,
				MasteryBand:    ClassifyMasteryBand(next.PKnow),
				Attempts:       next.Attempts,
				CorrectCount:   next.CorrectCount,
				AttemptsBefore: attemptsBefore,
				CorrectBefore:  correctBefore,
				DedupKey:       dedupKey,
				Deduplicated:   false,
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

type studentNodeKey struct {
	StudentID string
	NodeID    string
}

type preparedBatchObservation struct {
	OrigIdx         int
	StudentID       string
	SchoolID        string
	NodeID          string
	NodeName        string
	DedupKey        string
	IsIntraBatchDup bool
	Source          string
	IsCorrect       bool
}

// foldBKTObservations applies effective observations sequentially in memory,
// updating stateMap/existsMap and returning per-observation MasteryUpdateResult and dirty keys.
func foldBKTObservations(
	items []preparedBatchObservation,
	insertedDedupKeys map[string]struct{},
	stateMap map[studentNodeKey]BKTState,
	existsMap map[studentNodeKey]bool,
	totalResults int,
) ([]*MasteryUpdateResult, map[studentNodeKey]string) {
	results := make([]*MasteryUpdateResult, totalResults)
	dirtySchool := make(map[studentNodeKey]string)

	for _, item := range items {
		key := studentNodeKey{StudentID: item.StudentID, NodeID: item.NodeID}
		effective := item.DedupKey == ""
		if !effective && !item.IsIntraBatchDup {
			_, effective = insertedDedupKeys[item.DedupKey]
		}

		if !effective {
			if existsMap[key] {
				st := stateMap[key]
				results[item.OrigIdx] = &MasteryUpdateResult{
					NodeID:         item.NodeID,
					NodeName:       item.NodeName,
					PKnowBefore:    st.PKnow,
					PKnow:          st.PKnow,
					MasteryBand:    ClassifyMasteryBand(st.PKnow),
					Attempts:       st.Attempts,
					CorrectCount:   st.CorrectCount,
					AttemptsBefore: st.Attempts,
					CorrectBefore:  st.CorrectCount,
					DedupKey:       item.DedupKey,
					Deduplicated:   true,
				}
			}
			continue
		}

		st, exists := stateMap[key]
		if !exists {
			st = CreateInitialBKTState()
		}
		pKnowBefore := st.PKnow
		attemptsBefore := st.Attempts
		correctBefore := st.CorrectCount
		next := UpdateBKTMastery(st, item.IsCorrect)
		stateMap[key] = next
		existsMap[key] = true
		dirtySchool[key] = item.SchoolID

		results[item.OrigIdx] = &MasteryUpdateResult{
			NodeID:         item.NodeID,
			NodeName:       item.NodeName,
			PKnowBefore:    pKnowBefore,
			PKnow:          next.PKnow,
			MasteryBand:    ClassifyMasteryBand(next.PKnow),
			Attempts:       next.Attempts,
			CorrectCount:   next.CorrectCount,
			AttemptsBefore: attemptsBefore,
			CorrectBefore:  correctBefore,
			DedupKey:       item.DedupKey,
			Deduplicated:   false,
		}
	}
	return results, dirtySchool
}

// RecordKnowledgeObservationsBatch updates student_knowledge_mastery for a batch of observations
// using batched node resolution and single-transaction set-based PostgreSQL writes (chunked at defaultBKTObservationBatchSize).
// Within each transaction, mastery rows are locked and upserted in ascending (student_user_id, node_id) order to prevent deadlocks.
func RecordKnowledgeObservationsBatch(ctx context.Context, pool *pgxpool.Pool, observations []KnowledgeObservationInput) ([]*MasteryUpdateResult, error) {
	return recordKnowledgeObservationsBatchWithChunkSize(ctx, pool, observations, defaultBKTObservationBatchSize)
}

// RecordKnowledgeObservationsBatchInTx updates student_knowledge_mastery for a batch of observations
// inside a caller-managed PostgreSQL transaction (or savepoint), reusing batched node resolution,
// ascending (student_user_id, node_id) row locking, and set-based UNNEST upserts.
func RecordKnowledgeObservationsBatchInTx(ctx context.Context, tx pgx.Tx, observations []KnowledgeObservationInput) ([]*MasteryUpdateResult, error) {
	if tx == nil || len(observations) == 0 {
		return nil, nil
	}

	prepared, results, err := prepareBatchObservations(ctx, tx, observations)
	if err != nil {
		return nil, err
	}
	if len(prepared) == 0 {
		return results, nil
	}

	for start := 0; start < len(prepared); start += defaultBKTObservationBatchSize {
		end := min(start+defaultBKTObservationBatchSize, len(prepared))
		if err := recordKnowledgeObservationsChunkInTx(ctx, tx, prepared[start:end], results); err != nil {
			return nil, err
		}
	}
	return results, nil
}

func prepareBatchObservations(ctx context.Context, q pgxQuerier, observations []KnowledgeObservationInput) ([]preparedBatchObservation, []*MasteryUpdateResult, error) {
	validIndices := make([]int, 0, len(observations))
	lookups := make([]KnowledgeNodeLookup, 0, len(observations))
	for i, obs := range observations {
		if strings.TrimSpace(obs.StudentID) == "" || strings.TrimSpace(obs.SchoolID) == "" {
			continue
		}
		validIndices = append(validIndices, i)
		lookups = append(lookups, KnowledgeNodeLookup{
			NodeID:             obs.NodeID,
			KnowledgePointName: obs.KnowledgePointName,
			Subject:            obs.Subject,
			TextbookID:         obs.TextbookID,
			ChapterID:          obs.ChapterID,
		})
	}
	results := make([]*MasteryUpdateResult, len(observations))
	if len(validIndices) == 0 {
		return nil, results, nil
	}

	resolvedNodes, err := resolveKnowledgeNodesBatch(ctx, q, lookups)
	if err != nil {
		return nil, nil, err
	}

	prepared := make([]preparedBatchObservation, 0, len(validIndices))
	for idx, origIdx := range validIndices {
		rn := resolvedNodes[idx]
		if rn.ID == "" {
			continue
		}
		obs := observations[origIdx]
		trimmedKey := strings.TrimSpace(obs.IdempotencyKey)
		var dedupKey string
		if trimmedKey != "" {
			dedupKey = fmt.Sprintf("%s:%s", trimmedKey, rn.ID)
		}
		prepared = append(prepared, preparedBatchObservation{
			OrigIdx:   origIdx,
			StudentID: strings.TrimSpace(obs.StudentID),
			SchoolID:  strings.TrimSpace(obs.SchoolID),
			NodeID:    rn.ID,
			NodeName:  rn.NameZh,
			DedupKey:  dedupKey,
			Source:    strings.TrimSpace(obs.Source),
			IsCorrect: obs.IsCorrect,
		})
	}
	return prepared, results, nil
}

func recordKnowledgeObservationsBatchWithChunkSize(ctx context.Context, pool *pgxpool.Pool, observations []KnowledgeObservationInput, chunkSize int) ([]*MasteryUpdateResult, error) {
	if pool == nil || len(observations) == 0 {
		return nil, nil
	}
	if chunkSize <= 0 {
		chunkSize = defaultBKTObservationBatchSize
	}

	prepared, results, err := prepareBatchObservations(ctx, pool, observations)
	if err != nil {
		return nil, err
	}
	if len(prepared) == 0 {
		return results, nil
	}

	for start := 0; start < len(prepared); start += chunkSize {
		end := min(start+chunkSize, len(prepared))
		chunk := prepared[start:end]
		if err := recordKnowledgeObservationsChunk(ctx, pool, chunk, results); err != nil {
			return nil, err
		}
	}
	return results, nil
}

func recordKnowledgeObservationsChunk(
	ctx context.Context,
	pool *pgxpool.Pool,
	chunk []preparedBatchObservation,
	results []*MasteryUpdateResult,
) error {
	return repository.WithTx(ctx, pool, func(tx pgx.Tx) error {
		return recordKnowledgeObservationsChunkInTx(ctx, tx, chunk, results)
	})
}

func recordKnowledgeObservationsChunkInTx(
	ctx context.Context,
	tx pgx.Tx,
	chunk []preparedBatchObservation,
	results []*MasteryUpdateResult,
) error {
	// Mark intra-batch duplicate idempotency keys and prepare UNNEST arrays for idempotency insert.
	seenDedup := make(map[string]struct{}, len(chunk))
	idempIDs := make([]string, 0, len(chunk))
	idempKeys := make([]string, 0, len(chunk))
	idempSchools := make([]string, 0, len(chunk))
	idempStudents := make([]string, 0, len(chunk))
	idempNodes := make([]string, 0, len(chunk))
	idempSources := make([]string, 0, len(chunk))
	idempCorrect := make([]bool, 0, len(chunk))

	pairSet := make(map[studentNodeKey]struct{}, len(chunk))
	sortedPairs := make([]studentNodeKey, 0, len(chunk))

	for i := range chunk {
		item := &chunk[i]
		key := studentNodeKey{StudentID: item.StudentID, NodeID: item.NodeID}
		if _, exists := pairSet[key]; !exists {
			pairSet[key] = struct{}{}
			sortedPairs = append(sortedPairs, key)
		}
		if item.DedupKey != "" {
			if _, dup := seenDedup[item.DedupKey]; dup {
				item.IsIntraBatchDup = true
				continue
			}
			seenDedup[item.DedupKey] = struct{}{}
			idempIDs = append(idempIDs, auth.NewID("bktid", 10))
			idempKeys = append(idempKeys, item.DedupKey)
			idempSchools = append(idempSchools, item.SchoolID)
			idempStudents = append(idempStudents, item.StudentID)
			idempNodes = append(idempNodes, item.NodeID)
			idempSources = append(idempSources, item.Source)
			idempCorrect = append(idempCorrect, item.IsCorrect)
		}
	}

	// Sort (student_user_id, node_id) ascending for deadlock-free locking and upserts.
	slices.SortFunc(sortedPairs, func(a, b studentNodeKey) int {
		return cmp.Or(cmp.Compare(a.StudentID, b.StudentID), cmp.Compare(a.NodeID, b.NodeID))
	})

	pairStudents := make([]string, len(sortedPairs))
	pairNodes := make([]string, len(sortedPairs))
	for i, p := range sortedPairs {
		pairStudents[i] = p.StudentID
		pairNodes[i] = p.NodeID
	}

	insertedDedupKeys := make(map[string]struct{}, len(idempKeys))
	if len(idempKeys) > 0 {
		rows, err := tx.Query(
			ctx,
			`INSERT INTO bkt_observation_idempotency (
			   id, idempotency_key, school_id, student_user_id, node_id, source, is_correct
			 )
			 SELECT * FROM UNNEST(
			   $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::boolean[]
			 )
			 ON CONFLICT (idempotency_key) DO NOTHING
			 RETURNING idempotency_key`,
			idempIDs, idempKeys, idempSchools, idempStudents, idempNodes, idempSources, idempCorrect,
		)
		if err != nil {
			return err
		}
		for rows.Next() {
			var k string
			if rows.Scan(&k) == nil && k != "" {
				insertedDedupKeys[k] = struct{}{}
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
	}

	// Lock and read existing student_knowledge_mastery rows in deterministic ascending (student_user_id, node_id) order.
	stateMap := make(map[studentNodeKey]BKTState, len(sortedPairs))
	existsMap := make(map[studentNodeKey]bool, len(sortedPairs))
	mRows, err := tx.Query(
		ctx,
		`SELECT skm.student_user_id, skm.node_id, skm.p_know, skm.p_init, skm.p_transit, skm.p_guess, skm.p_slip, skm.attempts, skm.correct_count
		 FROM student_knowledge_mastery skm
		 JOIN UNNEST($1::text[], $2::text[]) AS k(student_user_id, node_id)
		   ON skm.student_user_id = k.student_user_id AND skm.node_id = k.node_id
		 ORDER BY skm.student_user_id ASC, skm.node_id ASC
		 FOR UPDATE OF skm`,
		pairStudents, pairNodes,
	)
	if err != nil {
		return err
	}
	for mRows.Next() {
		var k studentNodeKey
		var st BKTState
		if mRows.Scan(&k.StudentID, &k.NodeID, &st.PKnow, &st.PInit, &st.PTransit, &st.PGuess, &st.PSlip, &st.Attempts, &st.CorrectCount) == nil {
			stateMap[k] = st
			existsMap[k] = true
		}
	}
	if err := mRows.Err(); err != nil {
		mRows.Close()
		return err
	}
	mRows.Close()

	chunkResults, dirtySchool := foldBKTObservations(chunk, insertedDedupKeys, stateMap, existsMap, len(results))

	if len(dirtySchool) > 0 {
		upIDs := make([]string, 0, len(dirtySchool))
		upSchools := make([]string, 0, len(dirtySchool))
		upStudents := make([]string, 0, len(dirtySchool))
		upNodes := make([]string, 0, len(dirtySchool))
		upPKnows := make([]float64, 0, len(dirtySchool))
		upPInits := make([]float64, 0, len(dirtySchool))
		upPTransits := make([]float64, 0, len(dirtySchool))
		upPGuesses := make([]float64, 0, len(dirtySchool))
		upPSlips := make([]float64, 0, len(dirtySchool))
		upAttempts := make([]int, 0, len(dirtySchool))
		upCorrects := make([]int, 0, len(dirtySchool))

		// Emit upsert rows in deterministic ascending (student_user_id, node_id) order.
		for _, p := range sortedPairs {
			schoolID, isDirty := dirtySchool[p]
			if !isDirty {
				continue
			}
			st := stateMap[p]
			upIDs = append(upIDs, auth.NewID("skm", 10))
			upSchools = append(upSchools, schoolID)
			upStudents = append(upStudents, p.StudentID)
			upNodes = append(upNodes, p.NodeID)
			upPKnows = append(upPKnows, st.PKnow)
			upPInits = append(upPInits, st.PInit)
			upPTransits = append(upPTransits, st.PTransit)
			upPGuesses = append(upPGuesses, st.PGuess)
			upPSlips = append(upPSlips, st.PSlip)
			upAttempts = append(upAttempts, st.Attempts)
			upCorrects = append(upCorrects, st.CorrectCount)
		}

		now := time.Now().UTC()
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO student_knowledge_mastery (
			   id, school_id, student_user_id, node_id, p_know, p_init, p_transit, p_guess, p_slip,
			   attempts, correct_count, last_event_at, updated_at
			 )
			 SELECT
			   u.id, u.school_id, u.student_user_id, u.node_id, u.p_know, u.p_init, u.p_transit, u.p_guess, u.p_slip,
			   u.attempts, u.correct_count, $12::timestamptz, $12::timestamptz
			 FROM UNNEST(
			   $1::text[], $2::text[], $3::text[], $4::text[],
			   $5::double precision[], $6::double precision[], $7::double precision[], $8::double precision[], $9::double precision[],
			   $10::integer[], $11::integer[]
			 ) AS u(id, school_id, student_user_id, node_id, p_know, p_init, p_transit, p_guess, p_slip, attempts, correct_count)
			 ON CONFLICT (student_user_id, node_id) DO UPDATE SET
			   p_know = EXCLUDED.p_know,
			   attempts = EXCLUDED.attempts,
			   correct_count = EXCLUDED.correct_count,
			   last_event_at = EXCLUDED.last_event_at,
			   updated_at = EXCLUDED.updated_at`,
			upIDs, upSchools, upStudents, upNodes,
			upPKnows, upPInits, upPTransits, upPGuesses, upPSlips,
			upAttempts, upCorrects, now,
		); err != nil {
			return err
		}
	}

	for _, item := range chunk {
		results[item.OrigIdx] = chunkResults[item.OrigIdx]
	}
	return nil
}

// RecordKnowledgeObservationsBestEffort records a batch of observations without failing the caller.
func RecordKnowledgeObservationsBestEffort(ctx context.Context, pool *pgxpool.Pool, observations []KnowledgeObservationInput, source string) {
	if pool == nil || len(observations) == 0 {
		return
	}
	prepared := make([]KnowledgeObservationInput, 0, len(observations))
	for _, obs := range observations {
		if strings.TrimSpace(obs.StudentID) == "" || strings.TrimSpace(obs.SchoolID) == "" {
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "bkt_observation_skipped_invalid",
				slog.String("source", source),
				slog.String("student_id", obs.StudentID),
				slog.String("school_id", obs.SchoolID),
				slog.String("node_id", obs.NodeID),
				slog.String("knowledge_point", obs.KnowledgePointName),
			)
			continue
		}
		if strings.TrimSpace(obs.Source) == "" {
			obs.Source = source
		}
		prepared = append(prepared, obs)
	}
	if len(prepared) == 0 {
		return
	}
	if _, err := RecordKnowledgeObservationsBatch(ctx, pool, prepared); err != nil {
		slog.Default().LogAttrs(ctx, slog.LevelWarn, "bkt_observation_write_failed",
			slog.String("source", source),
			slog.Int("count", len(prepared)),
			slog.String("error", err.Error()),
		)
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
