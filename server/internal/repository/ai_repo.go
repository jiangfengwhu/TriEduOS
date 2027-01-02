package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

type AIRepository struct {
	pool *pgxpool.Pool
}

func NewAIRepository(pool *pgxpool.Pool) *AIRepository {
	return &AIRepository{pool: pool}
}

func (r *AIRepository) Pool() *pgxpool.Pool { return r.pool }

// ==================== AI Usage Logging ====================

type RecordAIUsageInput struct {
	SessionID        string
	UserID           *string
	Role             string
	ProviderID       string
	Model            string
	Locale           string
	Title            string
	PromptTokens     int
	CompletionTokens int
	TotalTokens      int
	LatencyMs        int64
	UsedFallback     bool
}

func (r *AIRepository) RecordAIUsage(ctx context.Context, in RecordAIUsageInput) error {
	if r.pool == nil {
		return nil
	}
	now := time.Now().UTC()
	title := strings.TrimSpace(in.Title)
	if len([]rune(title)) > 80 {
		title = string([]rune(title)[:80])
	}
	if title == "" {
		title = "AI Session"
	}
	role := in.Role
	if role != "teacher" && role != "student" && role != "parent" && role != "admin" {
		role = "student"
	}
	locale := in.Locale
	if locale != "en" {
		locale = "zh-CN"
	}

	_, err := r.pool.Exec(ctx,
		`INSERT INTO ai_sessions (id, user_id, role, provider_id, model, title, locale, created_at, updated_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		 ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at`,
		in.SessionID, in.UserID, role, in.ProviderID, in.Model, title, locale, now, now,
	)
	if err != nil {
		return err
	}

	usedFb := 0
	status := "success"
	if in.UsedFallback {
		usedFb = 1
		status = "fallback"
	}
	logID := "ail_" + ai.RandomHex(5)
	_, err = r.pool.Exec(ctx,
		`INSERT INTO ai_usage_logs
		  (id, session_id, user_id, provider_id, model, prompt_tokens, completion_tokens, total_tokens, latency_ms, used_fallback, status, created_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
		logID, in.SessionID, in.UserID, in.ProviderID, in.Model,
		in.PromptTokens, in.CompletionTokens, in.TotalTokens, in.LatencyMs, usedFb, status, now,
	)
	return err
}

// ==================== Textbook & Courseware Context ====================

func (r *AIRepository) GetTextbookChapterContext(ctx context.Context, schoolID, textbookID, chapterID string) (*ai.TextbookContextSummary, error) {
	normSchoolID := strings.TrimSpace(schoolID)
	tbID := strings.TrimSpace(textbookID)
	chID := strings.TrimSpace(chapterID)
	if tbID == "" && chID == "" {
		return nil, nil
	}

	var chRow struct {
		ID                 string
		TextbookID         string
		Code               string
		TitleZh            string
		TitleEn            string
		LearningObjectives string
		KeyPointsJSON      string
	}
	hasChapter := false
	if chID != "" {
		var (
			chQuery string
			chArgs  []any
		)
		switch {
		case normSchoolID != "" && tbID != "":
			chQuery = `SELECT tc.id, tc.textbook_id, tc.code, tc.title_zh, tc.title_en, tc.learning_objectives, tc.key_points_json
			 FROM textbook_chapters tc
			 JOIN textbooks tb ON tb.id = tc.textbook_id
			 WHERE tc.id = $1 AND tc.textbook_id = $2 AND (tb.school_id IS NULL OR tb.school_id = $3)
			 LIMIT 1`
			chArgs = []any{chID, tbID, normSchoolID}
		case normSchoolID != "":
			chQuery = `SELECT tc.id, tc.textbook_id, tc.code, tc.title_zh, tc.title_en, tc.learning_objectives, tc.key_points_json
			 FROM textbook_chapters tc
			 JOIN textbooks tb ON tb.id = tc.textbook_id
			 WHERE tc.id = $1 AND (tb.school_id IS NULL OR tb.school_id = $2)
			 LIMIT 1`
			chArgs = []any{chID, normSchoolID}
		case tbID != "":
			chQuery = `SELECT tc.id, tc.textbook_id, tc.code, tc.title_zh, tc.title_en, tc.learning_objectives, tc.key_points_json
			 FROM textbook_chapters tc
			 JOIN textbooks tb ON tb.id = tc.textbook_id
			 WHERE tc.id = $1 AND tc.textbook_id = $2 AND tb.school_id IS NULL
			 LIMIT 1`
			chArgs = []any{chID, tbID}
		default:
			chQuery = `SELECT tc.id, tc.textbook_id, tc.code, tc.title_zh, tc.title_en, tc.learning_objectives, tc.key_points_json
			 FROM textbook_chapters tc
			 JOIN textbooks tb ON tb.id = tc.textbook_id
			 WHERE tc.id = $1 AND tb.school_id IS NULL
			 LIMIT 1`
			chArgs = []any{chID}
		}

		err := r.pool.QueryRow(ctx, chQuery, chArgs...).Scan(
			&chRow.ID, &chRow.TextbookID, &chRow.Code, &chRow.TitleZh, &chRow.TitleEn, &chRow.LearningObjectives, &chRow.KeyPointsJSON,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		hasChapter = true
		if tbID == "" {
			tbID = chRow.TextbookID
		}
	}

	if tbID == "" {
		return nil, nil
	}

	var (
		tbQuery string
		tbArgs  []any
	)
	if normSchoolID != "" {
		tbQuery = `SELECT tb.id, cr.name_zh, tb.title_zh, tb.title_en, tb.edition_name, tb.publisher,
		        tb.school_system, tb.stage, tb.grade_level, tb.subject_code, tb.subject_zh, tb.subject_en
		 FROM textbooks tb
		 JOIN curriculum_regions cr ON cr.code = tb.region_code
		 WHERE tb.id = $1 AND (tb.school_id IS NULL OR tb.school_id = $2)
		 LIMIT 1`
		tbArgs = []any{tbID, normSchoolID}
	} else {
		tbQuery = `SELECT tb.id, cr.name_zh, tb.title_zh, tb.title_en, tb.edition_name, tb.publisher,
		        tb.school_system, tb.stage, tb.grade_level, tb.subject_code, tb.subject_zh, tb.subject_en
		 FROM textbooks tb
		 JOIN curriculum_regions cr ON cr.code = tb.region_code
		 WHERE tb.id = $1 AND tb.school_id IS NULL
		 LIMIT 1`
		tbArgs = []any{tbID}
	}

	var out ai.TextbookContextSummary
	err := r.pool.QueryRow(ctx, tbQuery, tbArgs...).Scan(
		&out.TextbookID, &out.RegionNameZh, &out.TitleZh, &out.TitleEn,
		&out.EditionName, &out.Publisher, &out.SchoolSystem, &out.Stage,
		&out.GradeLevel, &out.SubjectCode, &out.SubjectZh, &out.SubjectEn,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	if hasChapter {
		out.ChapterID = chRow.ID
		out.ChapterCode = chRow.Code
		out.ChapterTitleZh = chRow.TitleZh
		out.ChapterTitleEn = chRow.TitleEn
		out.LearningObjectives = chRow.LearningObjectives
		_ = json.Unmarshal([]byte(chRow.KeyPointsJSON), &out.KeyPoints)
	}

	if needsTextbookChunkFallback(out.LearningObjectives, out.KeyPoints) {
		excerpts, chunkErr := r.loadTextbookChapterExcerptChunks(ctx, normSchoolID, tbID, out.ChapterID)
		if chunkErr == nil && len(excerpts) > 0 {
			out.ContentExcerpts = excerpts
		}
	}
	return &out, nil
}

const (
	textbookChapterExcerptMaxChunks     = 6
	textbookChapterExcerptPerChunkRunes = 420
	textbookChapterExcerptTotalRunes    = 1600
)

func needsTextbookChunkFallback(learningObjectives string, keyPoints []string) bool {
	trimmedObj := strings.TrimSpace(learningObjectives)
	nonEmptyKP := 0
	for _, kp := range keyPoints {
		if strings.TrimSpace(kp) != "" {
			nonEmptyKP++
		}
	}
	if trimmedObj == "" && nonEmptyKP == 0 {
		return true
	}
	return utf8.RuneCountInString(trimmedObj) < 20 && nonEmptyKP < 2
}

func formatTextbookChapterExcerpts(chunks []documentExcerptChunk, maxChunks, perChunkRunes, totalRunes int) []string {
	if len(chunks) == 0 || maxChunks <= 0 || perChunkRunes <= 0 || totalRunes <= 0 {
		return nil
	}
	excerpts := make([]string, 0, min(len(chunks), maxChunks))
	usedRunes := 0
	for _, ch := range chunks {
		if len(excerpts) >= maxChunks || usedRunes >= totalRunes {
			break
		}
		body := strings.Join(strings.Fields(strings.TrimSpace(ch.Content)), " ")
		heading := strings.Join(strings.Fields(strings.TrimSpace(ch.Heading)), " ")
		if body == "" && heading == "" {
			continue
		}
		if utf8.RuneCountInString(body) > perChunkRunes {
			body = textutil.TruncateRunes(body, perChunkRunes)
		}
		var piece string
		switch {
		case ch.PageNumber > 0 && heading != "" && body != "":
			piece = fmt.Sprintf("[第%d页 · %s] %s", ch.PageNumber, heading, body)
		case ch.PageNumber > 0 && body != "":
			piece = fmt.Sprintf("[第%d页] %s", ch.PageNumber, body)
		case heading != "" && body != "":
			piece = fmt.Sprintf("[%s] %s", heading, body)
		case body != "":
			piece = body
		default:
			piece = heading
		}
		remaining := totalRunes - usedRunes
		if remaining <= 0 {
			break
		}
		if utf8.RuneCountInString(piece) > remaining {
			if remaining < 24 {
				break
			}
			piece = textutil.TruncateRunes(piece, remaining)
		}
		excerpts = append(excerpts, piece)
		usedRunes += utf8.RuneCountInString(piece)
	}
	if len(excerpts) == 0 {
		return nil
	}
	return excerpts
}

func (r *AIRepository) loadTextbookChapterExcerptChunks(
	ctx context.Context,
	schoolID, textbookID, chapterID string,
) ([]string, error) {
	if r == nil || r.pool == nil || strings.TrimSpace(textbookID) == "" {
		return nil, nil
	}
	normSchoolID := strings.TrimSpace(schoolID)
	tbID := strings.TrimSpace(textbookID)
	chID := strings.TrimSpace(chapterID)

	var (
		docQuery string
		docArgs  []any
	)
	if normSchoolID != "" {
		docQuery = `SELECT td.id
			FROM textbook_documents td
			JOIN textbooks tb ON tb.id = td.textbook_id
			WHERE td.textbook_id = $1
			  AND td.deleted_at IS NULL
			  AND td.source_type = 'textbook'
			  AND (
			      td.school_id = $2
			      OR (tb.school_id IS NULL AND td.r2_key LIKE 'builtin-textbooks/%')
			  )
			ORDER BY CASE WHEN ($3 <> '' AND td.chapter_id = $3) THEN 0 ELSE 1 END,
			         td.word_count DESC,
			         td.updated_at DESC
			LIMIT 3`
		docArgs = []any{tbID, normSchoolID, chID}
	} else {
		docQuery = `SELECT td.id
			FROM textbook_documents td
			JOIN textbooks tb ON tb.id = td.textbook_id
			WHERE td.textbook_id = $1
			  AND td.deleted_at IS NULL
			  AND td.source_type = 'textbook'
			  AND tb.school_id IS NULL
			  AND td.r2_key LIKE 'builtin-textbooks/%'
			ORDER BY CASE WHEN ($2 <> '' AND td.chapter_id = $2) THEN 0 ELSE 1 END,
			         td.word_count DESC,
			         td.updated_at DESC
			LIMIT 3`
		docArgs = []any{tbID, chID}
	}

	docRows, err := r.pool.Query(ctx, docQuery, docArgs...)
	if err != nil {
		return nil, err
	}
	docIDs := make([]string, 0, 3)
	for docRows.Next() {
		var id string
		if scanErr := docRows.Scan(&id); scanErr == nil && strings.TrimSpace(id) != "" {
			docIDs = append(docIDs, id)
		}
	}
	docRows.Close()
	if len(docIDs) == 0 {
		return nil, nil
	}

	queryChunks := func(sqlStr string, args ...any) ([]documentExcerptChunk, error) {
		rows, qErr := r.pool.Query(ctx, sqlStr, args...)
		if qErr != nil {
			return nil, qErr
		}
		defer rows.Close()
		out := make([]documentExcerptChunk, 0, textbookChapterExcerptMaxChunks)
		for rows.Next() {
			var docID string
			var item documentExcerptChunk
			if scanErr := rows.Scan(&docID, &item.PageNumber, &item.Heading, &item.Content); scanErr == nil {
				out = append(out, item)
			}
		}
		return out, nil
	}

	var chunks []documentExcerptChunk
	if chID != "" {
		chunks, err = queryChunks(
			`SELECT document_id, page_number, heading, content
			FROM (
				SELECT c.document_id, c.page_number, c.heading, c.content, c.chunk_index,
				       ROW_NUMBER() OVER (PARTITION BY c.document_id ORDER BY c.chunk_index ASC) AS rn
				FROM textbook_document_chunks c
				LEFT JOIN textbook_chapters tc ON tc.id = $2
				WHERE c.document_id = ANY($1)
				  AND (
				    c.chapter_id = $2
				    OR c.chapter_id IN (SELECT id FROM textbook_chapters WHERE parent_id = $2)
				    OR (c.chapter_id IS NULL AND tc.start_page IS NOT NULL AND tc.start_page > 0
				        AND c.page_number >= tc.start_page
				        AND (tc.end_page IS NULL OR c.page_number <= tc.end_page))
				  )
			) ranked
			WHERE rn <= 6
			ORDER BY document_id, chunk_index ASC`,
			docIDs, chID,
		)
		if err != nil {
			return nil, err
		}
	}
	if len(chunks) == 0 {
		chunks, err = queryChunks(documentExcerptChunksBatchSQL, docIDs)
		if err != nil {
			return nil, err
		}
	}

	return formatTextbookChapterExcerpts(
		chunks,
		textbookChapterExcerptMaxChunks,
		textbookChapterExcerptPerChunkRunes,
		textbookChapterExcerptTotalRunes,
	), nil
}

const (
	coursewareDocsByR2KeysStudentSQL = `SELECT r2_key, id, filename FROM textbook_documents
		WHERE r2_key = ANY($1) AND school_id = $2 AND deleted_at IS NULL AND source_type = 'textbook'`

	coursewareDocsByR2KeysAllSQL = `SELECT r2_key, id, filename FROM textbook_documents
		WHERE r2_key = ANY($1) AND school_id = $2 AND deleted_at IS NULL`

	coursewareChapterChunksBatchSQL = `SELECT document_id, page_number, heading, content, notes_text
		FROM (
			SELECT c.document_id, c.page_number, c.heading, c.content, c.notes_text, c.chunk_index,
			       ROW_NUMBER() OVER (PARTITION BY c.document_id ORDER BY c.chunk_index ASC) AS rn
			FROM textbook_document_chunks c
			LEFT JOIN textbook_chapters tc ON tc.id = $2
			WHERE c.document_id = ANY($1)
			  AND (
			    c.chapter_id = $2
			    OR c.chapter_id IN (SELECT id FROM textbook_chapters WHERE parent_id = $2)
			    OR (c.chapter_id IS NULL AND tc.start_page IS NOT NULL AND tc.start_page > 0
			        AND c.page_number >= tc.start_page
			        AND (tc.end_page IS NULL OR c.page_number <= tc.end_page))
			  )
		) ranked
		WHERE rn <= 12
		ORDER BY document_id, chunk_index ASC`

	coursewareFallbackChunksBatchSQL = `SELECT document_id, page_number, heading, content, notes_text
		FROM (
			SELECT document_id, page_number, heading, content, notes_text, chunk_index,
			       ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY chunk_index ASC) AS rn
			FROM textbook_document_chunks
			WHERE document_id = ANY($1)
		) ranked
		WHERE rn <= 12
		ORDER BY document_id, chunk_index ASC`

	documentExcerptDocsStudentBatchSQL = `SELECT id, filename FROM textbook_documents
		WHERE id = ANY($1) AND ($2 = '' OR school_id = $2) AND deleted_at IS NULL AND source_type = 'textbook'`

	documentExcerptDocsAllBatchSQL = `SELECT id, filename FROM textbook_documents
		WHERE id = ANY($1) AND ($2 = '' OR school_id = $2) AND deleted_at IS NULL`

	documentExcerptChapterChunksBatchSQL = `SELECT document_id, page_number, heading, content
		FROM (
			SELECT document_id, page_number, heading, content, chunk_index,
			       ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY chunk_index ASC) AS rn
			FROM textbook_document_chunks
			WHERE document_id = ANY($1)
			  AND (chapter_id = $2 OR chapter_id IN (SELECT id FROM textbook_chapters WHERE parent_id = $2))
		) ranked
		WHERE rn <= 6
		ORDER BY document_id, chunk_index ASC`

	documentExcerptChunksBatchSQL = `SELECT document_id, page_number, heading, content
		FROM (
			SELECT document_id, page_number, heading, content, chunk_index,
			       ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY chunk_index ASC) AS rn
			FROM textbook_document_chunks
			WHERE document_id = ANY($1)
		) ranked
		WHERE rn <= 6
		ORDER BY document_id, chunk_index ASC`

	bktPrerequisiteAncestorsSQL = `WITH RECURSIVE prereqs(node_id, depth) AS (
			SELECT DISTINCT e.source_node_id, 1
			FROM knowledge_edges e
			WHERE e.target_node_id = ANY($1)
			UNION
			SELECT e.source_node_id, p.depth + 1
			FROM knowledge_edges e
			INNER JOIN prereqs p ON e.target_node_id = p.node_id
			WHERE p.depth < 8
		)
		SELECT node_id
		FROM (
			SELECT node_id, MIN(depth) AS min_depth
			FROM prereqs
			GROUP BY node_id
		) dedup
		ORDER BY min_depth ASC, node_id ASC`
)

type coursewareChunkRow struct {
	PageNumber int
	Heading    string
	Content    string
	NotesText  string
}

type documentExcerptChunk struct {
	PageNumber int
	Heading    string
	Content    string
}

func isStudentCoursewareRole(role string) bool {
	r := strings.ToLower(strings.TrimSpace(role))
	return r == "" || r == "student"
}

func appendCoursewareChunk(
	sb *strings.Builder,
	writtenRunes *int,
	docName, heading string,
	page int,
	content, notes string,
	includeNotes bool,
	wroteAny *bool,
	maxChars int,
) bool {
	writePart := func(s string) {
		sb.WriteString(s)
		*writtenRunes += utf8.RuneCountInString(s)
	}
	if !*wroteAny {
		writePart(fmt.Sprintf("[Document: %s]\n", docName))
		*wroteAny = true
	}
	if heading != "" {
		writePart(fmt.Sprintf("## %s (p.%d)\n", heading, page))
	}
	if content != "" {
		writePart(content + "\n")
	}
	if includeNotes && notes != "" {
		writePart("Notes: " + notes + "\n")
	}
	return *writtenRunes >= maxChars
}

func (r *AIRepository) BuildCoursewareContext(
	ctx context.Context,
	schoolID string,
	role string,
	attachmentKeys []string,
	textbookID, chapterID string,
	maxChars int,
) (string, error) {
	if r == nil || r.pool == nil {
		return "", nil
	}
	if maxChars <= 0 {
		maxChars = 6000
	}
	isStudent := isStudentCoursewareRole(role)
	includeNotes := !isStudent

	seenDoc := make(map[string]struct{})
	var docIDs []string
	var docNames = make(map[string]string)

	cleanKeys := textutil.DedupeTrimmedStrings(attachmentKeys)
	if len(cleanKeys) > 0 {
		var rows pgx.Rows
		var err error
		if isStudent {
			rows, err = r.pool.Query(ctx, coursewareDocsByR2KeysStudentSQL, cleanKeys, schoolID)
		} else {
			rows, err = r.pool.Query(ctx, coursewareDocsByR2KeysAllSQL, cleanKeys, schoolID)
		}
		if err == nil {
			type docMeta struct {
				id   string
				name string
			}
			byKey := make(map[string]docMeta, len(cleanKeys))
			for rows.Next() {
				var r2Key, id, name string
				if err := rows.Scan(&r2Key, &id, &name); err == nil {
					if _, exists := byKey[r2Key]; !exists {
						byKey[r2Key] = docMeta{id: id, name: name}
					}
				}
			}
			rows.Close()
			for _, k := range cleanKeys {
				if dm, ok := byKey[k]; ok {
					if _, dup := seenDoc[dm.id]; !dup {
						seenDoc[dm.id] = struct{}{}
						docIDs = append(docIDs, dm.id)
						docNames[dm.id] = dm.name
					}
				}
			}
		}
	}

	if textbookID != "" || chapterID != "" {
		resolvedTBID := strings.TrimSpace(textbookID)
		resolvedChID := strings.TrimSpace(chapterID)
		if resolvedTBID == "" && resolvedChID != "" {
			_ = r.pool.QueryRow(ctx, `SELECT textbook_id FROM textbook_chapters WHERE id = $1 LIMIT 1`, resolvedChID).Scan(&resolvedTBID)
		}
		// 1) School-scoped documents: students are strictly limited to non-deleted public textbooks;
		//    teachers/admins may also retrieve school-scoped private courseware.
		var rows pgx.Rows
		var err error
		if isStudent {
			rows, err = r.pool.Query(ctx,
				`SELECT id, filename FROM textbook_documents
				 WHERE school_id = $1 AND deleted_at IS NULL AND source_type = 'textbook' AND parse_status = 'ready'
				   AND (($2 <> '' AND chapter_id = $2) OR ($3 <> '' AND textbook_id = $3))
				 ORDER BY CASE WHEN chapter_id = $2 THEN 0 ELSE 1 END, word_count DESC, updated_at DESC
				 LIMIT 3`,
				schoolID, resolvedChID, resolvedTBID,
			)
		} else {
			rows, err = r.pool.Query(ctx,
				`SELECT id, filename FROM textbook_documents
				 WHERE school_id = $1 AND deleted_at IS NULL AND parse_status = 'ready'
				   AND (($2 <> '' AND chapter_id = $2) OR ($3 <> '' AND textbook_id = $3))
				 ORDER BY CASE WHEN chapter_id = $2 THEN 0 ELSE 1 END, word_count DESC, updated_at DESC
				 LIMIT 3`,
				schoolID, resolvedChID, resolvedTBID,
			)
		}
		if err == nil {
			for rows.Next() {
				var id, name string
				if err := rows.Scan(&id, &name); err == nil {
					if _, ok := seenDoc[id]; !ok {
						seenDoc[id] = struct{}{}
						docIDs = append(docIDs, id)
						docNames[id] = name
					}
				}
			}
			rows.Close()
		}

		// 2) Built-in shared read-only textbook fallback (strictly restricted to builtin-textbooks/% keys;
		//    never exposes another school's private teacher courseware under schools/<otherSchool>/...).
		if len(docIDs) == 0 && resolvedTBID != "" {
			var id, name string
			err := r.pool.QueryRow(ctx,
				`SELECT id, filename FROM textbook_documents
				 WHERE textbook_id = $1
				   AND deleted_at IS NULL
				   AND source_type = 'textbook'
				   AND r2_key LIKE 'builtin-textbooks/%'
				   AND parse_status = 'ready'
				   AND word_count > 0
				 ORDER BY word_count DESC, updated_at DESC
				 LIMIT 1`,
				resolvedTBID,
			).Scan(&id, &name)
			if err == nil && id != "" {
				if _, ok := seenDoc[id]; !ok {
					seenDoc[id] = struct{}{}
					docIDs = append(docIDs, id)
					docNames[id] = name
				}
			}
		}
	}

	if len(docIDs) == 0 {
		return "", nil
	}

	resolvedChID := strings.TrimSpace(chapterID)
	chunksByDoc := make(map[string][]coursewareChunkRow, len(docIDs))

	if resolvedChID != "" {
		// Prioritize chunks explicitly bound to this chapter (or its child sections) or matching its page range
		rows, err := r.pool.Query(ctx, coursewareChapterChunksBatchSQL, docIDs, resolvedChID)
		if err == nil {
			for rows.Next() {
				var docID string
				var ch coursewareChunkRow
				if err := rows.Scan(&docID, &ch.PageNumber, &ch.Heading, &ch.Content, &ch.NotesText); err == nil {
					chunksByDoc[docID] = append(chunksByDoc[docID], ch)
				}
			}
			rows.Close()
		}
	}

	var missingDocIDs []string
	if resolvedChID == "" {
		missingDocIDs = docIDs
	} else {
		for _, docID := range docIDs {
			if len(chunksByDoc[docID]) == 0 {
				missingDocIDs = append(missingDocIDs, docID)
			}
		}
	}

	// Fallback to general sequential chunks only for documents where chapter-scoped query yielded nothing
	if len(missingDocIDs) > 0 {
		fallbackRows, fbErr := r.pool.Query(ctx, coursewareFallbackChunksBatchSQL, missingDocIDs)
		if fbErr == nil {
			for fallbackRows.Next() {
				var docID string
				var ch coursewareChunkRow
				if err := fallbackRows.Scan(&docID, &ch.PageNumber, &ch.Heading, &ch.Content, &ch.NotesText); err == nil {
					chunksByDoc[docID] = append(chunksByDoc[docID], ch)
				}
			}
			fallbackRows.Close()
		}
	}

	var sb strings.Builder
	writtenRunes := 0
	for _, docID := range docIDs {
		wroteAny := false
		for _, ch := range chunksByDoc[docID] {
			if appendCoursewareChunk(&sb, &writtenRunes, docNames[docID], ch.Heading, ch.PageNumber, ch.Content, ch.NotesText, includeNotes, &wroteAny, maxChars) {
				break
			}
		}
		if writtenRunes >= maxChars {
			break
		}
	}

	res := sb.String()
	if utf8.RuneCountInString(res) > maxChars {
		res = string([]rune(res)[:maxChars])
	}
	return strings.TrimSpace(res), nil
}

// ==================== Submission AI Grading ====================

type SubmissionGradeContext struct {
	SubmissionID            string
	AssignmentID            string
	StudentUserID           string
	ClassID                 string
	SchoolID                string
	AssignmentTitleZh       string
	AssignmentTitleEn       string
	AssignmentDescriptionZh string
	AssignmentDescriptionEn string
	MaxScore                int
	Rubric                  []ai.GeneratedAssignmentRubricItem
	QuestionsJSON           string
	StudentName             string
	StudentNameEn           string
	Content                 string
	AttachmentKey           string
	AttachmentKeys          []string
	SubmissionSource        string
}

func parseSubmissionAttachmentKeys(singleKey string, keysJSON string) []string {
	seen := make(map[string]struct{})
	out := make([]string, 0)
	add := func(k string) {
		trimmed := strings.TrimSpace(k)
		if trimmed == "" {
			return
		}
		if _, dup := seen[trimmed]; dup {
			return
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	if strings.TrimSpace(keysJSON) != "" && strings.TrimSpace(keysJSON) != "[]" {
		var parsed []string
		if json.Unmarshal([]byte(keysJSON), &parsed) == nil {
			for _, k := range parsed {
				add(k)
			}
		}
	}
	if len(out) == 0 && strings.TrimSpace(singleKey) != "" {
		add(singleKey)
	}
	return out
}

func (r *AIRepository) GetSubmissionGradeContext(ctx context.Context, submissionID string) (*SubmissionGradeContext, error) {
	var out SubmissionGradeContext
	var rubricJSON, attachmentKeysJSON string
	err := r.pool.QueryRow(ctx,
		`SELECT s.id, s.assignment_id, s.student_user_id, a.class_id, gc.school_id, a.title_zh, a.title_en,
		        a.description_zh, a.description_en, a.max_score, a.rubric_json, COALESCE(a.questions_json, '[]'),
		        u.display_name, u.display_name_en, s.content, COALESCE(s.attachment_key, ''),
		        COALESCE(s.attachment_keys_json, '[]'), COALESCE(s.submission_source, 'online')
		 FROM submissions s
		 JOIN assignments a ON a.id = s.assignment_id
		 JOIN grades_classes gc ON gc.id = a.class_id
		 JOIN users u ON u.id = s.student_user_id
		 WHERE s.id = $1 LIMIT 1`,
		submissionID,
	).Scan(
		&out.SubmissionID, &out.AssignmentID, &out.StudentUserID, &out.ClassID, &out.SchoolID,
		&out.AssignmentTitleZh, &out.AssignmentTitleEn,
		&out.AssignmentDescriptionZh, &out.AssignmentDescriptionEn,
		&out.MaxScore, &rubricJSON, &out.QuestionsJSON,
		&out.StudentName, &out.StudentNameEn, &out.Content, &out.AttachmentKey,
		&attachmentKeysJSON, &out.SubmissionSource,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("NOT_FOUND", "Submission not found")
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal([]byte(rubricJSON), &out.Rubric)
	out.AttachmentKeys = parseSubmissionAttachmentKeys(out.AttachmentKey, attachmentKeysJSON)
	return &out, nil
}

func (r *AIRepository) SaveSubmissionAIGrade(ctx context.Context, submissionID string, suggestion ai.AIGradeSuggestion) error {
	raw, err := json.Marshal(suggestion)
	if err != nil {
		return err
	}
	_, err = r.pool.Exec(ctx,
		`UPDATE submissions
		 SET ai_suggested_score = $1, ai_feedback_json = $2
		 WHERE id = $3`,
		float64(suggestion.SuggestedScore), string(raw), submissionID,
	)
	return err
}

// ==================== Practice Session Creation ====================

type SavePracticeSessionInput struct {
	SchoolID       string
	StudentUserID  string
	MistakeID      *string
	TutorSessionID *string
	TextbookID     *string
	ChapterID      *string
	Subject        string
	KnowledgePoint string
	Title          string
	Questions      []ai.PracticeQuestionItem
	AIProvider     string
	AIModel        string
}

func (r *AIRepository) SavePracticeSession(ctx context.Context, in SavePracticeSessionInput) (*PracticeSessionRow, error) {
	id := "prc_" + ai.RandomHex(5)
	now := time.Now().UTC()
	qJSON, _ := json.Marshal(in.Questions)

	_, err := r.pool.Exec(ctx,
		`INSERT INTO student_practice_sessions (
		   id, school_id, student_user_id, mistake_id, tutor_session_id, textbook_id, chapter_id,
		   subject, knowledge_point, title, questions_json, answers_json,
		   max_score, status, ai_provider, ai_model, created_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, '[]', 100, 'in_progress', $12, $13, $14)`,
		id, in.SchoolID, in.StudentUserID, in.MistakeID, in.TutorSessionID, in.TextbookID, in.ChapterID,
		in.Subject, in.KnowledgePoint, in.Title, string(qJSON),
		in.AIProvider, in.AIModel, now,
	)
	if err != nil {
		return nil, err
	}

	if in.MistakeID != nil && *in.MistakeID != "" {
		_, _ = r.pool.Exec(ctx,
			`UPDATE student_mistakes
			 SET practice_count = practice_count + 1, last_practiced_at = $1, updated_at = $1
			 WHERE id = $2`,
			now, *in.MistakeID,
		)
	}

	var p PracticeSessionRow
	err = r.pool.QueryRow(ctx,
		`SELECT id, school_id, student_user_id, mistake_id, tutor_session_id, textbook_id, chapter_id,
		        subject, knowledge_point, title, questions_json, answers_json,
		        score, max_score, status, ai_provider, ai_model, created_at, completed_at
		 FROM student_practice_sessions WHERE id = $1 LIMIT 1`,
		id,
	).Scan(
		&p.ID, &p.SchoolID, &p.StudentUserID, &p.MistakeID, &p.TutorSessionID, &p.TextbookID, &p.ChapterID,
		&p.Subject, &p.KnowledgePoint, &p.Title, &p.QuestionsJSON, &p.AnswersJSON,
		&p.Score, &p.MaxScore, &p.Status, &p.AIProvider, &p.AIModel, &p.CreatedAt, &p.CompletedAt,
	)
	if err != nil {
		return nil, err
	}
	return &p, nil
}

// ==================== Socratic Tutor Sessions ====================

type TutorSessionItem struct {
	ID                 string  `json:"id"`
	StudentUserID      string  `json:"studentUserId"`
	Title              string  `json:"title"`
	Subject            string  `json:"subject"`
	ClassID            *string `json:"classId"`
	AssignmentID       *string `json:"assignmentId"`
	MistakeID          *string `json:"mistakeId"`
	TextbookID         *string `json:"textbookId"`
	ChapterID          *string `json:"chapterId"`
	TextbookTitle      *string `json:"textbookTitle"`
	TextbookTitleEn    *string `json:"textbookTitleEn"`
	ChapterTitle       *string `json:"chapterTitle"`
	ChapterTitleEn     *string `json:"chapterTitleEn"`
	KnowledgePoint     string  `json:"knowledgePoint"`
	Locale             string  `json:"locale"`
	AIProvider         *string `json:"aiProvider"`
	AIModel            *string `json:"aiModel"`
	MessageCount       int     `json:"messageCount"`
	LastMessagePreview string  `json:"lastMessagePreview,omitempty"`
	CreatedAt          string  `json:"createdAt"`
	UpdatedAt          string  `json:"updatedAt"`
}

type TutorMessageItem struct {
	ID         string  `json:"id"`
	SessionID  string  `json:"sessionId"`
	Role       string  `json:"role"`
	Content    string  `json:"content"`
	HintLevel  int     `json:"hintLevel"`
	AIProvider *string `json:"aiProvider"`
	AIModel    *string `json:"aiModel"`
	CreatedAt  string  `json:"createdAt"`
}

type TutorSessionDetail struct {
	Session       TutorSessionItem   `json:"session"`
	Messages      []TutorMessageItem `json:"messages"`
	ScaffoldStage string             `json:"scaffoldStage,omitempty"`
	HintsUsed     int                `json:"hintsUsed"`
	MaxHintLevel  int                `json:"maxHintLevel"`
}

func scanTutorSession(row pgx.Row) (*TutorSessionItem, error) {
	var item TutorSessionItem
	var lastPreview *string
	var createdAt, updatedAt time.Time
	err := row.Scan(
		&item.ID, &item.StudentUserID, &item.Title, &item.Subject,
		&item.ClassID, &item.AssignmentID, &item.MistakeID,
		&item.TextbookID, &item.ChapterID,
		&item.TextbookTitle, &item.TextbookTitleEn,
		&item.ChapterTitle, &item.ChapterTitleEn,
		&item.KnowledgePoint, &item.Locale, &item.AIProvider, &item.AIModel,
		&item.MessageCount, &lastPreview,
		&createdAt, &updatedAt,
	)
	if err != nil {
		return nil, err
	}
	if lastPreview != nil {
		r := []rune(*lastPreview)
		if len(r) > 120 {
			item.LastMessagePreview = string(r[:120])
		} else {
			item.LastMessagePreview = *lastPreview
		}
	}
	item.CreatedAt = FormatISO(createdAt)
	item.UpdatedAt = FormatISO(updatedAt)
	return &item, nil
}

const tutorSessionSelectSQL = `
SELECT s.id, s.student_user_id, s.title, s.subject,
       s.class_id, s.assignment_id, s.mistake_id,
       s.textbook_id, s.chapter_id,
       tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en,
       ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en,
       s.knowledge_point, s.locale, s.ai_provider, s.ai_model,
       (SELECT COUNT(*) FROM student_tutor_messages m WHERE m.session_id = s.id) AS message_count,
       (SELECT m2.content FROM student_tutor_messages m2 WHERE m2.session_id = s.id ORDER BY m2.created_at DESC LIMIT 1) AS last_message_preview,
       s.created_at, s.updated_at
FROM student_tutor_sessions s
LEFT JOIN textbooks tb ON tb.id = s.textbook_id
LEFT JOIN textbook_chapters ch ON ch.id = s.chapter_id
`

func (r *AIRepository) ListTutorSessions(ctx context.Context, studentID string) ([]TutorSessionItem, error) {
	rows, err := r.pool.Query(ctx, tutorSessionSelectSQL+`WHERE s.student_user_id = $1 ORDER BY s.updated_at DESC LIMIT 50`, studentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]TutorSessionItem, 0)
	for rows.Next() {
		item, err := scanTutorSession(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *item)
	}
	return list, rows.Err()
}

type CreateTutorSessionRowInput struct {
	SchoolID       string
	StudentUserID  string
	Title          string
	Subject        string
	ClassID        *string
	AssignmentID   *string
	MistakeID      *string
	TextbookID     *string
	ChapterID      *string
	KnowledgePoint string
	Locale         string
}

func (r *AIRepository) CreateTutorSession(ctx context.Context, in CreateTutorSessionRowInput) (*TutorSessionDetail, error) {
	id := "tut_" + ai.RandomHex(5)
	now := time.Now().UTC()
	_, err := r.pool.Exec(ctx,
		`INSERT INTO student_tutor_sessions (
		   id, school_id, student_user_id, title, subject, class_id, assignment_id, mistake_id,
		   textbook_id, chapter_id, knowledge_point, locale, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
		id, in.SchoolID, in.StudentUserID, in.Title, in.Subject,
		in.ClassID, in.AssignmentID, in.MistakeID,
		in.TextbookID, in.ChapterID, in.KnowledgePoint, in.Locale, now, now,
	)
	if err != nil {
		return nil, err
	}
	return r.GetTutorSessionDetail(ctx, in.StudentUserID, id)
}

func (r *AIRepository) GetTutorSessionDetail(ctx context.Context, studentID, sessionID string) (*TutorSessionDetail, error) {
	sess, err := scanTutorSession(r.pool.QueryRow(ctx, tutorSessionSelectSQL+`WHERE s.id = $1 LIMIT 1`, sessionID))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("NOT_FOUND", "Tutor session not found")
	}
	if err != nil {
		return nil, err
	}
	if sess.StudentUserID != studentID {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not own this tutor session")
	}

	rows, err := r.pool.Query(ctx,
		`SELECT id, session_id, role, content, hint_level, ai_provider, ai_model, created_at
		 FROM student_tutor_messages
		 WHERE session_id = $1
		 ORDER BY created_at ASC, id ASC`,
		sessionID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	msgs := make([]TutorMessageItem, 0)
	for rows.Next() {
		var m TutorMessageItem
		var createdAt time.Time
		if err := rows.Scan(&m.ID, &m.SessionID, &m.Role, &m.Content, &m.HintLevel, &m.AIProvider, &m.AIModel, &createdAt); err != nil {
			return nil, err
		}
		m.CreatedAt = FormatISO(createdAt)
		msgs = append(msgs, m)
	}
	return &TutorSessionDetail{Session: *sess, Messages: msgs}, rows.Err()
}

func (r *AIRepository) AppendTutorMessages(
	ctx context.Context,
	studentID, sessionID, userContent, assistantContent string,
	hintLevel int,
	aiProvider, aiModel string,
) (TutorSessionItem, TutorMessageItem, TutorMessageItem, error) {
	userMsgID := "tmsg_" + ai.RandomHex(5)
	assistantMsgID := "tmsg_" + ai.RandomHex(5)
	userTime := time.Now().UTC()
	assistantTime := userTime.Add(2 * time.Millisecond)

	_, err := r.pool.Exec(ctx,
		`INSERT INTO student_tutor_messages (id, session_id, role, content, hint_level, created_at)
		 VALUES ($1, $2, 'user', $3, 0, $4)`,
		userMsgID, sessionID, userContent, userTime,
	)
	if err != nil {
		return TutorSessionItem{}, TutorMessageItem{}, TutorMessageItem{}, err
	}

	_, err = r.pool.Exec(ctx,
		`INSERT INTO student_tutor_messages (id, session_id, role, content, hint_level, ai_provider, ai_model, created_at)
		 VALUES ($1, $2, 'assistant', $3, $4, $5, $6, $7)`,
		assistantMsgID, sessionID, assistantContent, hintLevel, aiProvider, aiModel, assistantTime,
	)
	if err != nil {
		return TutorSessionItem{}, TutorMessageItem{}, TutorMessageItem{}, err
	}

	_, err = r.pool.Exec(ctx,
		`UPDATE student_tutor_sessions SET ai_provider = $1, ai_model = $2, updated_at = $3 WHERE id = $4`,
		aiProvider, aiModel, assistantTime, sessionID,
	)
	if err != nil {
		return TutorSessionItem{}, TutorMessageItem{}, TutorMessageItem{}, err
	}

	detail, err := r.GetTutorSessionDetail(ctx, studentID, sessionID)
	if err != nil {
		return TutorSessionItem{}, TutorMessageItem{}, TutorMessageItem{}, err
	}

	var uMsg, aMsg TutorMessageItem
	for _, m := range detail.Messages {
		if m.ID == userMsgID {
			uMsg = m
		}
		if m.ID == assistantMsgID {
			aMsg = m
		}
	}
	return detail.Session, uMsg, aMsg, nil
}

func (r *AIRepository) DeleteTutorSession(ctx context.Context, studentID, sessionID string) error {
	if _, err := r.GetTutorSessionDetail(ctx, studentID, sessionID); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `DELETE FROM student_tutor_sessions WHERE id = $1`, sessionID)
	return err
}

const (
	MaxTutorContextRunes        = 2400
	tutorCoreSectionBudget      = 700
	tutorLiveSectionBudget      = 450
	tutorBKTSectionBudget       = 400
	tutorCoursewareSectionLimit = 850
)

type TutorContextSection struct {
	Priority int
	MaxRunes int
	Content  string
}

// AssembleTutorContextWithBudget combines priority-ordered context sections while enforcing
// per-section and overall rune budgets so prompts stay bounded and fast.
func AssembleTutorContextWithBudget(sections []TutorContextSection, maxRunes int) string {
	if maxRunes <= 0 {
		maxRunes = MaxTutorContextRunes
	}
	ordered := make([]TutorContextSection, len(sections))
	copy(ordered, sections)
	// Insertion sort by ascending Priority (1 = highest priority)
	for i := 1; i < len(ordered); i++ {
		cur := ordered[i]
		j := i - 1
		for j >= 0 && ordered[j].Priority > cur.Priority {
			ordered[j+1] = ordered[j]
			j--
		}
		ordered[j+1] = cur
	}

	var kept []string
	used := 0
	for _, sec := range ordered {
		text := strings.TrimSpace(sec.Content)
		if text == "" {
			continue
		}
		if sec.MaxRunes > 0 {
			text = textutil.TruncateRunesWithEllipsis(strings.TrimSpace(text), sec.MaxRunes)
		}
		sepLen := 0
		if len(kept) > 0 {
			sepLen = 1 // "\n"
		}
		remaining := maxRunes - used - sepLen
		if remaining <= 12 {
			break
		}
		r := []rune(text)
		if len(r) > remaining {
			text = textutil.TruncateRunesWithEllipsis(strings.TrimSpace(text), remaining)
			r = []rune(text)
		}
		kept = append(kept, text)
		used += sepLen + len(r)
	}
	return strings.Join(kept, "\n")
}

func (r *AIRepository) BuildTutorContextSummaryWithOptions(
	ctx context.Context,
	studentID, schoolID string,
	sess TutorSessionItem,
	liveCtx *ai.AgentContextPayload,
) string {
	var coreParts []string
	var chapterKeyPoints []string
	if sess.Subject != "" {
		coreParts = append(coreParts, "Subject: "+sess.Subject)
	}
	if sess.AssignmentID != nil && *sess.AssignmentID != "" {
		var titleZh, descZh string
		if err := r.pool.QueryRow(ctx, `SELECT title_zh, description_zh FROM assignments WHERE id = $1 LIMIT 1`, *sess.AssignmentID).Scan(&titleZh, &descZh); err == nil {
			coreParts = append(coreParts, fmt.Sprintf("Linked Assignment: %s — %s", titleZh, textutil.TruncateRunesWithEllipsis(strings.TrimSpace(descZh), 180)))
		}
	}
	if sess.MistakeID != nil && *sess.MistakeID != "" {
		var kp, qText, stuAns, errReason string
		if err := r.pool.QueryRow(ctx,
			`SELECT knowledge_point, question_text, student_answer, error_reason
			 FROM student_mistakes WHERE id = $1 AND student_user_id = $2 LIMIT 1`,
			*sess.MistakeID, studentID,
		).Scan(&kp, &qText, &stuAns, &errReason); err == nil {
			coreParts = append(coreParts, fmt.Sprintf(`Linked Mistake (%s): Question="%s", Student's prior wrong answer="%s", Error reason="%s"`, kp, textutil.TruncateRunesWithEllipsis(strings.TrimSpace(qText), 160), textutil.TruncateRunesWithEllipsis(strings.TrimSpace(stuAns), 80), textutil.TruncateRunesWithEllipsis(strings.TrimSpace(errReason), 80)))
		}
	}
	tbID, chID := "", ""
	if sess.TextbookID != nil {
		tbID = *sess.TextbookID
	}
	if sess.ChapterID != nil {
		chID = *sess.ChapterID
	}
	if tbID != "" || chID != "" {
		if tbCtx, err := r.GetTextbookChapterContext(ctx, schoolID, tbID, chID); err == nil && tbCtx != nil {
			coreParts = append(coreParts, fmt.Sprintf("Regional Textbook: %s %s (%s, %s, %s)", tbCtx.RegionNameZh, tbCtx.TitleZh, tbCtx.EditionName, tbCtx.Publisher, tbCtx.SchoolSystem))
			if tbCtx.ChapterTitleZh != "" {
				coreParts = append(coreParts, fmt.Sprintf("Textbook Chapter: %s %s", tbCtx.ChapterCode, tbCtx.ChapterTitleZh))
			}
			if tbCtx.LearningObjectives != "" {
				coreParts = append(coreParts, "Chapter Objectives: "+textutil.TruncateRunesWithEllipsis(strings.TrimSpace(tbCtx.LearningObjectives), 140))
			}
			if len(tbCtx.KeyPoints) > 0 {
				chapterKeyPoints = tbCtx.KeyPoints
				coreParts = append(coreParts, "Core Knowledge Points: "+strings.Join(tbCtx.KeyPoints, " / "))
			}
		}
	}
	focusKP := strings.TrimSpace(sess.KnowledgePoint)
	if focusKP != "" {
		coreParts = append(coreParts, "Focus Knowledge Point: "+focusKP)
	}

	// Priority 2: Live workspace context synced from drawer capsule
	var liveParts []string
	var docIDsFromLive []string
	if liveCtx != nil {
		tab := strings.TrimSpace(liveCtx.TabLabel)
		if tab == "" {
			tab = strings.TrimSpace(liveCtx.ActiveTab)
		}
		if tab != "" {
			liveParts = append(liveParts, "当前页面: "+tab)
		}
		if len(liveCtx.Entities) > 0 {
			limit := min(len(liveCtx.Entities), 5)
			entLabels := make([]string, 0, limit)
			for _, e := range liveCtx.Entities[:limit] {
				sub := ""
				if e.Sublabel != "" {
					sub = " (" + e.Sublabel + ")"
				}
				entLabels = append(entLabels, fmt.Sprintf("[%s] %s%s", e.Type, e.Label, sub))
				if focusKP == "" && (e.Type == "knowledge_node" || e.Type == "mistake" || e.Type == "chapter") && strings.TrimSpace(e.Label) != "" {
					focusKP = strings.TrimSpace(e.Label)
				}
				if e.Type == "textbook" && tbID == "" {
					tbID = strings.TrimSpace(e.ID)
				}
				if e.Type == "chapter" && chID == "" {
					chID = strings.TrimSpace(e.ID)
				}
				if e.Type == "document" && strings.TrimSpace(e.ID) != "" {
					docIDsFromLive = append(docIDsFromLive, strings.TrimSpace(e.ID))
				}
			}
			liveParts = append(liveParts, "聚焦上下文实体: "+strings.Join(entLabels, "；"))
		}
		if strings.TrimSpace(liveCtx.Summary) != "" {
			liveParts = append(liveParts, "工作台摘要: "+textutil.TruncateRunesWithEllipsis(strings.TrimSpace(liveCtx.Summary), 220))
		}
	}

	// Priority 3: BKT weak prerequisite concepts for the focus knowledge point / chapter
	bktLine := r.buildBKTWeakPrerequisitesLine(ctx, studentID, focusKP, chapterKeyPoints, sess.Subject)

	// Priority 4: School courseware / textbook document excerpts
	coursewareLine := ""
	if r.pool != nil {
		if schoolID == "" {
			_ = r.pool.QueryRow(ctx, `SELECT school_id FROM users WHERE id = $1 LIMIT 1`, studentID).Scan(&schoolID)
		}
		var cwText string
		if len(docIDsFromLive) > 0 {
			cwText = r.buildDocumentExcerptByIDs(ctx, schoolID, "student", docIDsFromLive, chID, tutorCoursewareSectionLimit)
		}
		if cwText == "" && (tbID != "" || chID != "") {
			cwText, _ = r.BuildCoursewareContext(ctx, schoolID, "student", nil, tbID, chID, tutorCoursewareSectionLimit)
		}
		if strings.TrimSpace(cwText) != "" {
			coursewareLine = "校本讲义片段:\n" + cwText
		}
	}

	return AssembleTutorContextWithBudget([]TutorContextSection{
		{Priority: 1, MaxRunes: tutorCoreSectionBudget, Content: strings.Join(coreParts, "\n")},
		{Priority: 2, MaxRunes: tutorLiveSectionBudget, Content: strings.Join(liveParts, "\n")},
		{Priority: 3, MaxRunes: tutorBKTSectionBudget, Content: bktLine},
		{Priority: 4, MaxRunes: tutorCoursewareSectionLimit, Content: coursewareLine},
	}, MaxTutorContextRunes)
}

func formatDocumentExcerpts(
	docIDs []string,
	docNames map[string]string,
	chunksByDoc map[string][]documentExcerptChunk,
	maxChars int,
) string {
	if len(docIDs) == 0 || maxChars <= 0 {
		return ""
	}
	var sb strings.Builder
	writtenRunes := 0
	writePart := func(s string) {
		sb.WriteString(s)
		writtenRunes += utf8.RuneCountInString(s)
	}
	for _, docID := range docIDs {
		filename, ok := docNames[docID]
		if !ok {
			continue
		}
		writePart(fmt.Sprintf("[讲义: %s]\n", filename))
		if writtenRunes >= maxChars {
			break
		}
		for _, ch := range chunksByDoc[docID] {
			if ch.Heading != "" {
				writePart(fmt.Sprintf("## %s (p.%d)\n", ch.Heading, ch.PageNumber))
			}
			if ch.Content != "" {
				writePart(ch.Content + "\n")
			}
			if writtenRunes >= maxChars {
				break
			}
		}
		if writtenRunes >= maxChars {
			break
		}
	}
	return textutil.TruncateRunesWithEllipsis(strings.TrimSpace(sb.String()), maxChars)
}

func (r *AIRepository) buildDocumentExcerptByIDs(ctx context.Context, schoolID, role string, docIDs []string, chapterID string, maxChars int) string {
	if r.pool == nil || len(docIDs) == 0 {
		return ""
	}
	if maxChars <= 0 {
		maxChars = tutorCoursewareSectionLimit
	}
	cleanDocIDs := textutil.DedupeTrimmedStrings(docIDs)
	if len(cleanDocIDs) == 0 {
		return ""
	}

	isStudent := isStudentCoursewareRole(role)
	var docRows pgx.Rows
	var queryErr error
	if isStudent {
		docRows, queryErr = r.pool.Query(ctx, documentExcerptDocsStudentBatchSQL, cleanDocIDs, schoolID)
	} else {
		docRows, queryErr = r.pool.Query(ctx, documentExcerptDocsAllBatchSQL, cleanDocIDs, schoolID)
	}
	if queryErr != nil {
		return ""
	}
	docNames := make(map[string]string, len(cleanDocIDs))
	for docRows.Next() {
		var id, filename string
		if err := docRows.Scan(&id, &filename); err == nil {
			docNames[id] = filename
		}
	}
	docRows.Close()

	validDocIDs := make([]string, 0, len(docNames))
	for _, id := range cleanDocIDs {
		if _, ok := docNames[id]; ok {
			validDocIDs = append(validDocIDs, id)
		}
	}
	if len(validDocIDs) == 0 {
		return ""
	}

	resolvedChID := strings.TrimSpace(chapterID)
	var chunkRows pgx.Rows
	var chunkErr error
	if resolvedChID != "" {
		chunkRows, chunkErr = r.pool.Query(ctx, documentExcerptChapterChunksBatchSQL, validDocIDs, resolvedChID)
	} else {
		chunkRows, chunkErr = r.pool.Query(ctx, documentExcerptChunksBatchSQL, validDocIDs)
	}
	if chunkErr != nil {
		return ""
	}
	chunksByDoc := make(map[string][]documentExcerptChunk, len(validDocIDs))
	for chunkRows.Next() {
		var docID string
		var ch documentExcerptChunk
		if err := chunkRows.Scan(&docID, &ch.PageNumber, &ch.Heading, &ch.Content); err == nil {
			chunksByDoc[docID] = append(chunksByDoc[docID], ch)
		}
	}
	chunkRows.Close()

	return formatDocumentExcerpts(validDocIDs, docNames, chunksByDoc, maxChars)
}

func (r *AIRepository) buildBKTWeakPrerequisitesLine(
	ctx context.Context,
	studentID, focusKP string,
	chapterKeyPoints []string,
	subject string,
) string {
	if r.pool == nil || strings.TrimSpace(studentID) == "" {
		return ""
	}
	type kgNode struct {
		ID      string
		NameZh  string
		NameEn  string
		Subject string
		PKnow   float64
	}
	rows, err := r.pool.Query(ctx, `
		SELECT kn.id, kn.name_zh, kn.name_en, kn.subject_zh, COALESCE(m.p_know, 0.25)
		FROM knowledge_nodes kn
		LEFT JOIN student_knowledge_mastery m ON m.node_id = kn.id AND m.student_user_id = $1
		LIMIT 200`, studentID)
	if err != nil {
		return ""
	}
	defer rows.Close()

	nodeByID := make(map[string]kgNode)
	var allNodes []kgNode
	for rows.Next() {
		var n kgNode
		if err := rows.Scan(&n.ID, &n.NameZh, &n.NameEn, &n.Subject, &n.PKnow); err == nil {
			nodeByID[n.ID] = n
			allNodes = append(allNodes, n)
		}
	}
	if len(allNodes) == 0 {
		return ""
	}

	// Find candidate target nodes matching focusKP or chapterKeyPoints
	candidates := make([]string, 0, len(chapterKeyPoints)+1)
	if strings.TrimSpace(focusKP) != "" {
		candidates = append(candidates, strings.TrimSpace(focusKP))
	}
	candidates = append(candidates, chapterKeyPoints...)

	var targetIDs []string
	for _, cand := range candidates {
		candLower := strings.ToLower(cand)
		for _, n := range allNodes {
			zhLower := strings.ToLower(n.NameZh)
			enLower := strings.ToLower(n.NameEn)
			if zhLower == candLower || enLower == candLower ||
				(len([]rune(candLower)) >= 2 && (strings.Contains(zhLower, candLower) || strings.Contains(candLower, zhLower))) {
				targetIDs = append(targetIDs, n.ID)
				break
			}
		}
		if len(targetIDs) >= 2 {
			break
		}
	}

	var weakLabels []string
	seenWeak := make(map[string]struct{})
	const weakThreshold = 0.60

	if len(targetIDs) > 0 {
		edgeRows, err := r.pool.Query(ctx, bktPrerequisiteAncestorsSQL, targetIDs)
		if err == nil {
			for edgeRows.Next() {
				var prereqID string
				if err := edgeRows.Scan(&prereqID); err == nil {
					if n, ok := nodeByID[prereqID]; ok && n.PKnow < weakThreshold {
						if _, dup := seenWeak[n.ID]; !dup {
							seenWeak[n.ID] = struct{}{}
							weakLabels = append(weakLabels, fmt.Sprintf("%s（掌握度 %.0f%%）", n.NameZh, math.Round(n.PKnow*100)))
							if len(weakLabels) >= 5 {
								break
							}
						}
					}
				}
			}
			edgeRows.Close()
		}
	}

	// Fallback: if no prerequisite ancestors matched, surface up to 3 weakest nodes in the same subject
	if len(weakLabels) == 0 && strings.TrimSpace(subject) != "" {
		subjLower := strings.ToLower(strings.TrimSpace(subject))
		for _, n := range allNodes {
			if n.PKnow < weakThreshold && (strings.Contains(strings.ToLower(n.Subject), subjLower) || strings.Contains(subjLower, strings.ToLower(n.Subject))) {
				weakLabels = append(weakLabels, fmt.Sprintf("%s（掌握度 %.0f%%）", n.NameZh, math.Round(n.PKnow*100)))
				if len(weakLabels) >= 3 {
					break
				}
			}
		}
	}

	if len(weakLabels) == 0 {
		return ""
	}
	if len(weakLabels) > 5 {
		weakLabels = weakLabels[:5]
	}
	return "BKT 薄弱前置点: " + strings.Join(weakLabels, "、")
}

type BKTUpdateResult struct {
	Matched     bool    `json:"matched"`
	NodeID      string  `json:"nodeId,omitempty"`
	NodeName    string  `json:"nodeName,omitempty"`
	PKnowBefore float64 `json:"pKnowBefore"`
	PKnowAfter  float64 `json:"pKnowAfter"`
	MasteryBand string  `json:"masteryBand"`
}

// ==================== Parent AI Context & Weekly Report ====================

func (r *AIRepository) EnsureParentLinkedToChild(ctx context.Context, user *auth.AuthUser, studentID string) (schoolID, displayName, displayNameEn string, err error) {
	if user.Role == "admin" {
		err = r.pool.QueryRow(ctx, `SELECT school_id, display_name, display_name_en FROM users WHERE id = $1 LIMIT 1`, studentID).
			Scan(&schoolID, &displayName, &displayNameEn)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", "", apierror.NotFound("NOT_FOUND", "Student not found")
		}
		return
	}
	err = r.pool.QueryRow(ctx,
		`SELECT u.school_id, u.display_name, u.display_name_en
		 FROM parent_student_links l
		 JOIN users u ON u.id = l.student_user_id
		 WHERE l.parent_user_id = $1 AND l.student_user_id = $2
		 LIMIT 1`,
		user.ID, studentID,
	).Scan(&schoolID, &displayName, &displayNameEn)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", "", apierror.Forbidden("FORBIDDEN", "Parent is not linked to this student")
	}
	return
}

func (r *AIRepository) GetChildAIContextSummary(ctx context.Context, user *auth.AuthUser, studentID string) (ai.ChildAIContextSummary, error) {
	_, name, nameEn, err := r.EnsureParentLinkedToChild(ctx, user, studentID)
	if err != nil {
		return ai.ChildAIContextSummary{}, err
	}

	out := ai.ChildAIContextSummary{
		DisplayName:    name,
		DisplayNameEn:  nameEn,
		AttendanceRate: 100,
	}

	rows, err := r.pool.Query(ctx,
		`SELECT gc.id, gc.class_name, gc.class_name_en
		 FROM class_enrollments ce
		 JOIN grades_classes gc ON gc.id = ce.class_id
		 WHERE ce.student_user_id = $1`,
		studentID,
	)
	var classIDs []string
	if err == nil {
		for rows.Next() {
			var cid, cn, cnEn string
			if err := rows.Scan(&cid, &cn, &cnEn); err == nil {
				classIDs = append(classIDs, cid)
				if out.ClassName == "" {
					out.ClassName = cn
					out.ClassNameEn = cnEn
				}
			}
		}
		rows.Close()
	}

	// Attendance (last 30 calendar days, matching parent hub window)
	cutoffDate := time.Now().UTC().AddDate(0, 0, -29).Format("2006-01-02")
	attRows, err := r.pool.Query(
		ctx,
		`SELECT status FROM attendance_records
		 WHERE student_user_id = $1 AND record_date >= $2
		 ORDER BY record_date DESC, created_at DESC, id DESC
		 LIMIT 500`,
		studentID, cutoffDate,
	)
	if err == nil {
		total, present := 0, 0
		for attRows.Next() {
			var st string
			if err := attRows.Scan(&st); err == nil {
				total++
				if st == "present" || st == "excused" {
					present++
				}
			}
		}
		attRows.Close()
		if total > 0 {
			out.AttendanceRate = math.Round(float64(present) / float64(total) * 100)
		}
	}

	// Weak points
	mRows, err := r.pool.Query(ctx,
		`SELECT subject, knowledge_point FROM student_mistakes
		 WHERE student_user_id = $1 AND mastery_status != 'mastered'
		 ORDER BY updated_at DESC LIMIT 20`,
		studentID,
	)
	if err == nil {
		seen := make(map[string]struct{})
		for mRows.Next() {
			var subj, kp string
			if err := mRows.Scan(&subj, &kp); err == nil {
				label := fmt.Sprintf("%s：%s", subj, kp)
				if _, ok := seen[label]; !ok {
					seen[label] = struct{}{}
					out.WeakPoints = append(out.WeakPoints, label)
				}
			}
		}
		mRows.Close()
	}

	// Assignments
	if len(classIDs) > 0 {
		aRows, err := r.pool.Query(ctx,
			`SELECT COALESCE(s.status, 'pending'),
			        CASE WHEN `+parentReleasedSubmissionGradePredicateSQL+` THEN s.score ELSE NULL END,
			        a.max_score
			 FROM assignments a
			 LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = $1
			 WHERE a.class_id = ANY($2) AND a.deleted_at IS NULL AND a.status != 'draft'
			   `+parentVisibleAssignmentFilterSQL,
			studentID, classIDs,
		)
		if err == nil {
			var pctSum float64
			graded := 0
			for aRows.Next() {
				var st string
				var sc *float64
				var maxScore int
				if err := aRows.Scan(&st, &sc, &maxScore); err == nil {
					out.TotalAssignments++
					if st == "submitted" || st == "graded" || st == "late" {
						out.CompletedAssignments++
					}
					if sc != nil {
						denom := float64(maxScore)
						if denom <= 0 {
							denom = 100
						}
						pctSum += (*sc / denom) * 100.0
						graded++
					}
				}
			}
			aRows.Close()
			if graded > 0 {
				avg := math.Round((pctSum/float64(graded))*10) / 10
				out.AverageScore = &avg
			}
		}
	}
	return out, nil
}

// parentVisibleAssignmentFilterSQL ensures parent-facing AI context and weekly report
// queries never leak unpublished scheduled assignments or tiered/targeted assignments
// addressed exclusively to other students.
const parentVisibleAssignmentFilterSQL = `AND (a.publish_at IS NULL OR a.publish_at <= NOW())
			   AND (COALESCE(NULLIF(BTRIM(a.target_student_ids_json), ''), '[]') = '[]'
			        OR COALESCE(NULLIF(BTRIM(a.target_student_ids_json), ''), '[]')::jsonb ? $1)`

// parentReleasedSubmissionGradePredicateSQL ensures parent-facing AI context and weekly report
// queries only aggregate released grades/feedback (historical NULL values default to 'released'),
// while keeping assignment completion counts and returned-for-revision notes intact.
const parentReleasedSubmissionGradePredicateSQL = `COALESCE(s.grade_release_status, 'released') = 'released'`

type PeriodAggregation struct {
	AttendanceRate         float64
	AttendanceRecordsCount int
	PresentCount           int
	LateCount              int
	AbsentCount            int
	ExcusedCount           int
	AverageScore           *float64
	CompletedAssignments   int
	TotalAssignments       int
	GradedAssignments      int
	TotalMistakes          int
	MasteredMistakes       int
	ReviewingMistakes      int
	UnmasteredMistakes     int
	SubjectBreakdown       []ai.ParentWeeklySubjectMetric
	RecentGradedNotes      []string
	WeakKnowledgePoints    []string
	AttendanceNotes        []string
}

// ResolveLocalizedTitle picks titleEn when locale is "en" and titleEn is non-empty,
// safely falling back to titleZh (or vice versa for zh-CN).
func ResolveLocalizedTitle(locale, titleZh, titleEn string) string {
	zh := strings.TrimSpace(titleZh)
	en := strings.TrimSpace(titleEn)
	if locale == "en" {
		if en != "" {
			return en
		}
		return zh
	}
	if zh != "" {
		return zh
	}
	return en
}

type subjectMetricAcc struct {
	subjectZh            string
	subjectEn            string
	completedAssignments int
	totalAssignments     int
	gradedAssignments    int
	pctSum               float64
	totalMistakes        int
	masteredMistakes     int
}

func finalizeSubjectBreakdown(order []string, byKey map[string]*subjectMetricAcc) []ai.ParentWeeklySubjectMetric {
	if len(order) == 0 {
		return nil
	}
	out := make([]ai.ParentWeeklySubjectMetric, 0, len(order))
	for _, k := range order {
		acc := byKey[k]
		if acc == nil {
			continue
		}
		var avg *float64
		if acc.gradedAssignments > 0 {
			v := math.Round((acc.pctSum/float64(acc.gradedAssignments))*10) / 10
			avg = &v
		}
		subZh := acc.subjectZh
		subEn := acc.subjectEn
		if subEn == "" {
			subEn = subZh
		}
		if subZh == "" {
			subZh = subEn
		}
		out = append(out, ai.ParentWeeklySubjectMetric{
			SubjectZh:            subZh,
			SubjectEn:            subEn,
			CompletedAssignments: acc.completedAssignments,
			TotalAssignments:     acc.totalAssignments,
			GradedAssignments:    acc.gradedAssignments,
			AverageScore:         avg,
			TotalMistakes:        acc.totalMistakes,
			MasteredMistakes:     acc.masteredMistakes,
		})
	}
	return out
}

func combineTextAndVoiceFeedback(textFeedback, voiceTranscript, locale string) string {
	fb := strings.TrimSpace(textFeedback)
	vt := strings.TrimSpace(voiceTranscript)
	if vt == "" {
		return fb
	}
	// Truncate overly long voice transcripts to keep weekly report prompts concise.
	if utf8.RuneCountInString(vt) > 220 {
		vt = string([]rune(vt)[:220]) + "…"
	}
	if fb == "" {
		if locale == "en" {
			return "[Voice Feedback] " + vt
		}
		return "[语音评语] " + vt
	}
	if locale == "en" {
		return fb + " | [Voice Feedback] " + vt
	}
	return fb + " ｜ [语音评语] " + vt
}

func formatHomeSchoolVoiceNote(subject, transcript, locale string) string {
	tr := strings.TrimSpace(transcript)
	if tr == "" {
		return ""
	}
	if utf8.RuneCountInString(tr) > 220 {
		tr = string([]rune(tr)[:220]) + "…"
	}
	subj := strings.TrimSpace(subject)
	if locale == "en" {
		if subj != "" {
			return fmt.Sprintf("[Teacher Voice Note - %s] %s", subj, tr)
		}
		return "[Teacher Voice Note] " + tr
	}
	if subj != "" {
		return fmt.Sprintf("[教师家校语音·%s] %s", subj, tr)
	}
	return "[教师家校语音] " + tr
}

func (r *AIRepository) AggregateWeeklyPeriodData(ctx context.Context, studentID string, classIDs []string, startDate, endDate, locale string) (PeriodAggregation, error) {
	var agg PeriodAggregation
	startTS := startDate + "T00:00:00Z"
	endTS := endDate + "T23:59:59Z"

	subjectOrder := make([]string, 0)
	subjectMap := make(map[string]*subjectMetricAcc)
	getSubjectAcc := func(nameZh, nameEn string) *subjectMetricAcc {
		zh := strings.TrimSpace(nameZh)
		en := strings.TrimSpace(nameEn)
		if zh == "" && en == "" {
			zh = "综合学科"
			en = "General"
		}
		key := strings.ToLower(zh)
		if key == "" {
			key = strings.ToLower(en)
		}
		if existing, ok := subjectMap[key]; ok {
			if existing.subjectEn == "" && en != "" {
				existing.subjectEn = en
			}
			if existing.subjectZh == "" && zh != "" {
				existing.subjectZh = zh
			}
			return existing
		}
		acc := &subjectMetricAcc{subjectZh: zh, subjectEn: en}
		subjectMap[key] = acc
		subjectOrder = append(subjectOrder, key)
		return acc
	}

	// Attendance
	attRows, err := r.pool.Query(ctx,
		`SELECT status, COALESCE(note_zh, ''), COALESCE(note_en, '') FROM attendance_records
		 WHERE student_user_id = $1 AND record_date >= $2 AND record_date <= $3`,
		studentID, startDate, endDate,
	)
	if err == nil {
		for attRows.Next() {
			var st, noteZh, noteEn string
			if err := attRows.Scan(&st, &noteZh, &noteEn); err == nil {
				agg.AttendanceRecordsCount++
				switch st {
				case "present":
					agg.PresentCount++
				case "late":
					agg.LateCount++
				case "absent":
					agg.AbsentCount++
				case "excused":
					agg.ExcusedCount++
				}
				note := ResolveLocalizedTitle(locale, noteZh, noteEn)
				if note != "" {
					agg.AttendanceNotes = append(agg.AttendanceNotes, note)
				}
			}
		}
		attRows.Close()
		if agg.AttendanceRecordsCount > 0 {
			agg.AttendanceRate = math.Round(float64(agg.PresentCount+agg.ExcusedCount) / float64(agg.AttendanceRecordsCount) * 100)
		}
	}

	// Assignments (with course subject, bilingual titles, and completed voice feedback transcripts)
	if len(classIDs) > 0 {
		aRows, err := r.pool.Query(ctx,
			`SELECT COALESCE(a.title_zh, ''), COALESCE(a.title_en, ''),
			        COALESCE(c.name_zh, ''), COALESCE(c.name_en, ''),
			        COALESCE(s.status, 'pending'),
			        CASE WHEN `+parentReleasedSubmissionGradePredicateSQL+` THEN s.score ELSE NULL END,
			        a.max_score,
			        CASE WHEN s.status = 'returned' OR `+parentReleasedSubmissionGradePredicateSQL+` THEN COALESCE(s.feedback, '') ELSE '' END,
			        CASE WHEN (s.status = 'returned' OR `+parentReleasedSubmissionGradePredicateSQL+`) AND s.voice_feedback_transcript_status = 'completed'
			             THEN COALESCE(s.voice_feedback_transcript, '') ELSE '' END
			 FROM assignments a
			 LEFT JOIN subjects_courses c ON c.id = a.course_id
			 LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = $1
			 WHERE a.class_id = ANY($2) AND a.deleted_at IS NULL AND a.status != 'draft'
			   `+parentVisibleAssignmentFilterSQL+`
			   AND ((a.due_at >= $3::timestamptz AND a.due_at <= $4::timestamptz)
			        OR (s.submitted_at >= $3::timestamptz AND s.submitted_at <= $4::timestamptz)
			        OR s.status = 'returned')`,
			studentID, classIDs, startTS, endTS,
		)
		if err == nil {
			var pctSum float64
			for aRows.Next() {
				var titleZh, titleEn, courseZh, courseEn, st, fb, voiceTranscript string
				var sc *float64
				var maxScore int
				if err := aRows.Scan(&titleZh, &titleEn, &courseZh, &courseEn, &st, &sc, &maxScore, &fb, &voiceTranscript); err == nil {
					title := ResolveLocalizedTitle(locale, titleZh, titleEn)
					subAcc := getSubjectAcc(courseZh, courseEn)
					agg.TotalAssignments++
					subAcc.totalAssignments++
					if st == "submitted" || st == "graded" || st == "late" {
						agg.CompletedAssignments++
						subAcc.completedAssignments++
					}
					combinedFeedback := combineTextAndVoiceFeedback(fb, voiceTranscript, locale)
					if st == "returned" {
						note := combinedFeedback
						if note == "" {
							if locale == "en" {
								note = "Returned for revision; review together at home and resubmit."
							} else {
								note = "已退回订正，建议在家核对并重新提交"
							}
						}
						if locale == "en" {
							agg.RecentGradedNotes = append(agg.RecentGradedNotes, fmt.Sprintf("%s (Needs Revision): %s", title, note))
						} else {
							agg.RecentGradedNotes = append(agg.RecentGradedNotes, fmt.Sprintf("%s（待订正）: %s", title, note))
						}
					}
					if sc != nil {
						agg.GradedAssignments++
						subAcc.gradedAssignments++
						denom := float64(maxScore)
						if denom <= 0 {
							denom = 100
						}
						pct := (*sc / denom) * 100.0
						pctSum += pct
						subAcc.pctSum += pct
						if st != "returned" && combinedFeedback != "" {
							agg.RecentGradedNotes = append(agg.RecentGradedNotes, fmt.Sprintf("%s: %s", title, combinedFeedback))
						}
					}
				}
			}
			aRows.Close()
			if agg.GradedAssignments > 0 {
				avg := math.Round((pctSum/float64(agg.GradedAssignments))*10) / 10
				agg.AverageScore = &avg
			}
		}
	}

	// Home-school teacher voice messages with completed transcripts in period (best-effort graceful degradation)
	if vRows, vErr := r.pool.Query(ctx,
		`SELECT COALESCE(m.subject, ''), COALESCE(m.audio_transcript, '')
		 FROM home_school_messages m
		 JOIN users su ON su.id = m.sender_user_id
		 WHERE m.student_user_id = $1
		   AND m.recalled_at IS NULL
		   AND su.role IN ('teacher', 'admin')
		   AND m.audio_transcript_status = 'completed'
		   AND NULLIF(BTRIM(m.audio_transcript), '') IS NOT NULL
		   AND m.created_at >= $2::timestamptz AND m.created_at <= $3::timestamptz
		 ORDER BY m.created_at DESC
		 LIMIT 5`,
		studentID, startTS, endTS,
	); vErr == nil {
		for vRows.Next() {
			var subj, tr string
			if vRows.Scan(&subj, &tr) == nil {
				if note := formatHomeSchoolVoiceNote(subj, tr, locale); note != "" {
					agg.RecentGradedNotes = append(agg.RecentGradedNotes, note)
				}
			}
		}
		vRows.Close()
	}

	// Mistakes in period
	mRows, err := r.pool.Query(ctx,
		`SELECT subject, knowledge_point, mastery_status
		 FROM student_mistakes
		 WHERE student_user_id = $1 AND updated_at >= $2::timestamptz AND updated_at <= $3::timestamptz`,
		studentID, startTS, endTS,
	)
	if err == nil {
		for mRows.Next() {
			var subj, kp, st string
			if err := mRows.Scan(&subj, &kp, &st); err == nil {
				agg.TotalMistakes++
				subAcc := getSubjectAcc(subj, subj)
				subAcc.totalMistakes++
				switch st {
				case "mastered":
					agg.MasteredMistakes++
					subAcc.masteredMistakes++
				case "reviewing":
					agg.ReviewingMistakes++
					agg.WeakKnowledgePoints = append(agg.WeakKnowledgePoints, fmt.Sprintf("%s：%s", subj, kp))
				default:
					agg.UnmasteredMistakes++
					agg.WeakKnowledgePoints = append(agg.WeakKnowledgePoints, fmt.Sprintf("%s：%s", subj, kp))
				}
			}
		}
		mRows.Close()
	}

	agg.SubjectBreakdown = finalizeSubjectBreakdown(subjectOrder, subjectMap)
	return agg, nil
}

func (r *AIRepository) GetCumulativeMistakeCounts(ctx context.Context, studentID string) (total, mastered int, err error) {
	err = r.pool.QueryRow(ctx,
		`SELECT COUNT(*), COALESCE(SUM(CASE WHEN mastery_status = 'mastered' THEN 1 ELSE 0 END), 0)
		 FROM student_mistakes WHERE student_user_id = $1`,
		studentID,
	).Scan(&total, &mastered)
	return
}

func (r *AIRepository) GetStudentEnrolledClasses(ctx context.Context, studentID string) ([]string, []string, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT gc.id, gc.class_name
		 FROM class_enrollments ce
		 JOIN grades_classes gc ON gc.id = ce.class_id
		 WHERE ce.student_user_id = $1`,
		studentID,
	)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var ids, names []string
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err == nil {
			ids = append(ids, id)
			names = append(names, name)
		}
	}
	return ids, names, rows.Err()
}

func (r *AIRepository) SaveParentWeeklyReport(
	ctx context.Context,
	schoolID, studentID, parentID, locale, weekStart, weekEnd string,
	metrics ai.ParentWeeklyReportMetrics,
	aiRes ai.ParentWeeklyReportAIResult,
) (ParentWeeklyReportItem, error) {
	now := time.Now().UTC()

	hlJSON, _ := json.Marshal(aiRes.Highlights)
	wpJSON, _ := json.Marshal(aiRes.WeakPoints)
	shJSON, _ := json.Marshal(aiRes.StudyHabits)
	ptJSON, _ := json.Marshal(aiRes.ParentTips)
	metJSON, _ := json.Marshal(metrics)
	usedFb := 0
	if aiRes.UsedFallback {
		usedFb = 1
	}

	var existingID string
	lookupErr := r.pool.QueryRow(ctx,
		`SELECT id FROM parent_weekly_reports
		 WHERE student_user_id = $1 AND parent_user_id = $2 AND week_start = $3 AND week_end = $4
		 ORDER BY created_at DESC LIMIT 1`,
		studentID, parentID, weekStart, weekEnd,
	).Scan(&existingID)

	var id string
	if lookupErr == nil && existingID != "" {
		id = existingID
		_, err := r.pool.Exec(ctx,
			`UPDATE parent_weekly_reports
			 SET locale = $1, title = $2, summary = $3,
			     highlights_json = $4, weak_points_json = $5, study_habits_json = $6,
			     parent_tips_json = $7, metrics_snapshot_json = $8,
			     ai_provider = $9, ai_model = $10, used_fallback = $11, created_at = $12
			 WHERE id = $13`,
			locale, aiRes.Title, aiRes.Summary,
			string(hlJSON), string(wpJSON), string(shJSON),
			string(ptJSON), string(metJSON),
			string(aiRes.Provider), aiRes.Model, usedFb, now, id,
		)
		if err != nil {
			return ParentWeeklyReportItem{}, err
		}
		_, _ = r.pool.Exec(ctx,
			`DELETE FROM parent_weekly_reports
			 WHERE student_user_id = $1 AND parent_user_id = $2 AND week_start = $3 AND week_end = $4 AND id != $5`,
			studentID, parentID, weekStart, weekEnd, id,
		)
	} else {
		id = "pwr_" + ai.RandomHex(6)
		_, err := r.pool.Exec(ctx,
			`INSERT INTO parent_weekly_reports (
			   id, school_id, student_user_id, parent_user_id, locale, week_start, week_end,
			   title, summary, highlights_json, weak_points_json, study_habits_json,
			   parent_tips_json, metrics_snapshot_json, ai_provider, ai_model, used_fallback, created_at
			 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
			id, schoolID, studentID, parentID, locale, weekStart, weekEnd,
			aiRes.Title, aiRes.Summary, string(hlJSON), string(wpJSON), string(shJSON),
			string(ptJSON), string(metJSON), string(aiRes.Provider), aiRes.Model, usedFb, now,
		)
		if err != nil {
			return ParentWeeklyReportItem{}, err
		}
	}

	var metMap map[string]any
	_ = json.Unmarshal(metJSON, &metMap)
	prov := string(aiRes.Provider)
	model := aiRes.Model
	return ParentWeeklyReportItem{
		ID:              id,
		StudentUserID:   studentID,
		ParentUserID:    parentID,
		Locale:          locale,
		WeekStart:       weekStart,
		WeekEnd:         weekEnd,
		Title:           aiRes.Title,
		Summary:         aiRes.Summary,
		Highlights:      aiRes.Highlights,
		WeakPoints:      aiRes.WeakPoints,
		StudyHabits:     aiRes.StudyHabits,
		ParentTips:      aiRes.ParentTips,
		MetricsSnapshot: metMap,
		AIProvider:      &prov,
		AIModel:         &model,
		UsedFallback:    aiRes.UsedFallback,
		CreatedAt:       FormatISO(now),
	}, nil
}

// ==================== Message Translation ====================

type MessageTranslationRecord struct {
	ID               string
	SchoolID         string
	SenderUserID     string
	RecipientUserID  string
	StudentUserID    string
	ClassID          string
	SenderName       string
	SenderNameEn     string
	SenderRole       string
	RecipientName    string
	RecipientNameEn  string
	RecipientRole    string
	StudentName      string
	StudentNameEn    string
	ClassName        string
	ClassNameEn      string
	Body             string
	RecalledAt       *time.Time
	TranslationsJSON *string
}

func (r *AIRepository) GetMessageForTranslation(ctx context.Context, messageID string) (*MessageTranslationRecord, error) {
	var rec MessageTranslationRecord
	err := r.pool.QueryRow(ctx,
		`SELECT m.id, m.school_id, m.sender_user_id, m.recipient_user_id,
		        COALESCE(m.student_user_id, ''), COALESCE(m.class_id, ''),
		        COALESCE(su.display_name, ''), COALESCE(su.display_name_en, ''), COALESCE(su.role, ''),
		        COALESCE(ru.display_name, ''), COALESCE(ru.display_name_en, ''), COALESCE(ru.role, ''),
		        COALESCE(stu.display_name, ''), COALESCE(stu.display_name_en, ''),
		        COALESCE(gc.class_name, ''), COALESCE(gc.class_name_en, ''),
		        m.body, m.recalled_at, m.translations_json
		 FROM home_school_messages m
		 LEFT JOIN users su ON su.id = m.sender_user_id
		 LEFT JOIN users ru ON ru.id = m.recipient_user_id
		 LEFT JOIN users stu ON stu.id = m.student_user_id
		 LEFT JOIN grades_classes gc ON gc.id = m.class_id
		 WHERE m.id = $1 LIMIT 1`,
		messageID,
	).Scan(
		&rec.ID, &rec.SchoolID, &rec.SenderUserID, &rec.RecipientUserID,
		&rec.StudentUserID, &rec.ClassID,
		&rec.SenderName, &rec.SenderNameEn, &rec.SenderRole,
		&rec.RecipientName, &rec.RecipientNameEn, &rec.RecipientRole,
		&rec.StudentName, &rec.StudentNameEn,
		&rec.ClassName, &rec.ClassNameEn,
		&rec.Body, &rec.RecalledAt, &rec.TranslationsJSON,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("NOT_FOUND", "Message not found")
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (r *AIRepository) UpdateMessageTranslations(ctx context.Context, messageID string, translations map[string]string) error {
	raw, err := json.Marshal(translations)
	if err != nil {
		return err
	}
	_, err = r.pool.Exec(ctx, `UPDATE home_school_messages SET translations_json = $1 WHERE id = $2`, string(raw), messageID)
	return err
}

// ==================== Document OCR Page Persistence ====================

func (r *AIRepository) SaveOCRPageText(ctx context.Context, docID string, chapterID *string, pageNumber int, ocrText string) error {
	now := time.Now().UTC()
	var existingID string
	err := r.pool.QueryRow(ctx,
		`SELECT id FROM textbook_document_chunks WHERE document_id = $1 AND page_number = $2 LIMIT 1`,
		docID, pageNumber,
	).Scan(&existingID)

	if err == nil && existingID != "" {
		if _, err := r.pool.Exec(ctx,
			`UPDATE textbook_document_chunks SET content = $1, is_ocr = 1 WHERE id = $2`,
			ocrText, existingID,
		); err != nil {
			return err
		}
	} else {
		chunkID := "chk_" + ai.RandomHex(7)
		heading := fmt.Sprintf("第 %d 页（OCR 识别）", pageNumber)
		if _, err := r.pool.Exec(ctx,
			`INSERT INTO textbook_document_chunks (
			   id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text, is_ocr, created_at
			 ) VALUES ($1, $2, $3, $4, $5, $6, $7, '', 1, $8)`,
			chunkID, docID, pageNumber-1, pageNumber, chapterID, heading, ocrText, now,
		); err != nil {
			return err
		}
	}

	// Recompute total words, summary, and remaining scanned pages
	rows, err := r.pool.Query(ctx,
		`SELECT page_number, content, notes_text FROM textbook_document_chunks WHERE document_id = $1 ORDER BY page_number ASC`,
		docID,
	)
	if err != nil {
		return err
	}
	defer rows.Close()

	totalWords := 0
	var summaryParts []string
	maxPage := pageNumber
	for rows.Next() {
		var p int
		var content, notes string
		if err := rows.Scan(&p, &content, &notes); err == nil {
			if p > maxPage {
				maxPage = p
			}
			totalWords += len([]rune(strings.TrimSpace(content))) + len([]rune(strings.TrimSpace(notes)))
			if len(summaryParts) < 3 && strings.TrimSpace(content) != "" {
				rContent := []rune(strings.TrimSpace(content))
				if len(rContent) > 200 {
					rContent = rContent[:200]
				}
				summaryParts = append(summaryParts, string(rContent))
			}
		}
	}
	summary := strings.Join(summaryParts, "\n")
	if len([]rune(summary)) > 500 {
		summary = string([]rune(summary)[:500])
	}

	var prevScannedJSON string
	_ = r.pool.QueryRow(ctx, `SELECT scanned_pages_json FROM textbook_documents WHERE id = $1`, docID).Scan(&prevScannedJSON)
	var prevScanned []int
	_ = json.Unmarshal([]byte(prevScannedJSON), &prevScanned)
	remaining := make([]int, 0, len(prevScanned))
	for _, sp := range prevScanned {
		if sp != pageNumber {
			remaining = append(remaining, sp)
		}
	}
	remJSON, _ := json.Marshal(remaining)
	parseStatus := "ready"
	if len(remaining) > 0 {
		parseStatus = "needs_ocr"
	}

	_, err = r.pool.Exec(ctx,
		`UPDATE textbook_documents
		 SET word_count = $1, summary_text = $2, scanned_pages_json = $3,
		     page_count = GREATEST(page_count, $4), parse_status = $5, updated_at = $6
		 WHERE id = $7`,
		totalWords, summary, string(remJSON), maxPage, parseStatus, now, docID,
	)
	return err
}

// ==================== Home-School Read-Only Tutor Review & Guardrail Events ====================

// AIGuardrailEventItem represents a persisted AI guardrail audit event for home-school review.
type AIGuardrailEventItem struct {
	ID                 string  `json:"id"`
	SchoolID           string  `json:"schoolId"`
	StudentUserID      string  `json:"studentUserId"`
	SessionID          *string `json:"sessionId,omitempty"`
	AgentSessionID     *string `json:"agentSessionId,omitempty"`
	Category           string  `json:"category"`
	RuleHit            string  `json:"ruleHit"`
	Action             string  `json:"action"`
	RedactedSummary    string  `json:"redactedSummary"`
	Status             string  `json:"status"`
	AcknowledgedBy     *string `json:"acknowledgedBy,omitempty"`
	AcknowledgedByName *string `json:"acknowledgedByName,omitempty"`
	AcknowledgedAt     *string `json:"acknowledgedAt,omitempty"`
	CreatedAt          string  `json:"createdAt"`
}

// CreateAIGuardrailEventInput captures fields needed to persist an AI guardrail event.
type CreateAIGuardrailEventInput struct {
	SchoolID        string
	StudentUserID   string
	SessionID       *string
	AgentSessionID  *string
	Category        string
	RuleHit         string
	Action          string
	RedactedSummary string
}

// TutorReviewSessionItem extends TutorSessionItem with read-only review telemetry
// (hints consumed & guardrail event summary badges).
type TutorReviewSessionItem struct {
	TutorSessionItem
	HintsUsed            int  `json:"hintsUsed"`
	GuardrailEventsCount int  `json:"guardrailEventsCount"`
	HasCrisisAlert       bool `json:"hasCrisisAlert"`
	HasAnswerLeak        bool `json:"hasAnswerLeak"`
}

// TutorStuckKnowledgePoint summarizes a high-frequency stuck topic in AI tutor sessions.
type TutorStuckKnowledgePoint struct {
	Subject        string `json:"subject"`
	KnowledgePoint string `json:"knowledgePoint"`
	SessionCount   int    `json:"sessionCount"`
	HintsUsed      int    `json:"hintsUsed"`
}

// TutorReviewSummary aggregates recent AI tutor activity and guardrail alerts for home-school overview.
type TutorReviewSummary struct {
	WindowDays               int                        `json:"windowDays"`
	RecentSessionCount       int                        `json:"recentSessionCount"`
	TotalHintsUsed           int                        `json:"totalHintsUsed"`
	UnacknowledgedAlertCount int                        `json:"unacknowledgedAlertCount"`
	OpenCrisisAlertCount     int                        `json:"openCrisisAlertCount"`
	TopStuckKnowledgePoints  []TutorStuckKnowledgePoint `json:"topStuckKnowledgePoints"`
}

// GuardrailAlertRecipient represents a parent or homeroom teacher who should receive crisis alerts.
type GuardrailAlertRecipient struct {
	UserID      string
	Role        string
	DisplayName string
}

// CanReviewStudentTutor verifies whether a parent, teacher, or admin is authorized
// to read-only review a specific student's AI tutor sessions and guardrail events.
// Enforces strict same-school isolation, parent_student_links binding, and
// homeroom/subject/collaborator class access (reusing TeacherClassAccessPredicate).
func (r *AIRepository) CanReviewStudentTutor(ctx context.Context, viewer *auth.AuthUser, studentID string) (bool, error) {
	if viewer == nil || strings.TrimSpace(studentID) == "" || strings.TrimSpace(viewer.SchoolID) == "" {
		return false, nil
	}
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}

	targetStudentID := strings.TrimSpace(studentID)

	// 1. Strict same-school target student check (prevents cross-school access).
	var studentExists bool
	if err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS(
		   SELECT 1 FROM users
		   WHERE id = $1 AND school_id = $2 AND role = 'student'
		 )`,
		targetStudentID, viewer.SchoolID,
	).Scan(&studentExists); err != nil {
		return false, apierror.Internal("Failed to verify student school scope")
	}
	if !studentExists {
		return false, nil
	}

	switch viewer.Role {
	case "admin":
		return true, nil
	case "parent":
		var linked bool
		if err := r.pool.QueryRow(
			ctx,
			`SELECT EXISTS(
			   SELECT 1 FROM parent_student_links
			   WHERE parent_user_id = $1 AND student_user_id = $2
			 )`,
			viewer.ID, targetStudentID,
		).Scan(&linked); err != nil {
			return false, apierror.Internal("Failed to verify parent-student relationship")
		}
		return linked, nil
	case "teacher":
		var teaches bool
		if err := r.pool.QueryRow(
			ctx,
			`SELECT EXISTS(
			   SELECT 1
			   FROM class_enrollments ce
			   JOIN grades_classes gc ON gc.id = ce.class_id
			   WHERE ce.student_user_id = $1
			     AND `+TeacherClassAccessPredicate("gc", "$2", "$3", false)+`
			 )`,
			targetStudentID, viewer.ID, viewer.SchoolID,
		).Scan(&teaches); err != nil {
			return false, apierror.Internal("Failed to verify teacher-student relationship")
		}
		return teaches, nil
	default:
		return false, nil
	}
}

// ListTutorSessionsForReview returns read-only AI tutor sessions for a target student within a school,
// enriched with hint ladder usage and guardrail event indicators.
func (r *AIRepository) ListTutorSessionsForReview(ctx context.Context, schoolID, studentID string, limit int) ([]TutorReviewSessionItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 100 {
		limit = 50
	}

	rows, err := r.pool.Query(ctx, `
SELECT s.id, s.student_user_id, s.title, s.subject,
       s.class_id, s.assignment_id, s.mistake_id,
       s.textbook_id, s.chapter_id,
       tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en,
       ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en,
       s.knowledge_point, s.locale, s.ai_provider, s.ai_model,
       (SELECT COUNT(*) FROM student_tutor_messages m WHERE m.session_id = s.id) AS message_count,
       (SELECT m2.content FROM student_tutor_messages m2 WHERE m2.session_id = s.id ORDER BY m2.created_at DESC LIMIT 1) AS last_message_preview,
       s.created_at, s.updated_at,
       (SELECT COUNT(*) FROM student_tutor_messages mh WHERE mh.session_id = s.id AND mh.role = 'assistant' AND mh.hint_level > 0) AS hints_used,
       (SELECT COUNT(*) FROM ai_guardrail_events ge WHERE ge.session_id = s.id) AS guardrail_events_count,
       EXISTS(SELECT 1 FROM ai_guardrail_events ge WHERE ge.session_id = s.id AND ge.category IN ('self_harm_crisis', 'bullying_crisis', 'minor_harmful_content')) AS has_crisis_alert,
       EXISTS(SELECT 1 FROM ai_guardrail_events ge WHERE ge.session_id = s.id AND ge.category = 'socratic_answer_leak') AS has_answer_leak
FROM student_tutor_sessions s
LEFT JOIN textbooks tb ON tb.id = s.textbook_id
LEFT JOIN textbook_chapters ch ON ch.id = s.chapter_id
WHERE s.student_user_id = $1 AND s.school_id = $2
ORDER BY s.updated_at DESC
LIMIT $3`, studentID, schoolID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]TutorReviewSessionItem, 0)
	for rows.Next() {
		var item TutorReviewSessionItem
		var lastPreview *string
		var createdAt, updatedAt time.Time
		if err := rows.Scan(
			&item.ID, &item.StudentUserID, &item.Title, &item.Subject,
			&item.ClassID, &item.AssignmentID, &item.MistakeID,
			&item.TextbookID, &item.ChapterID,
			&item.TextbookTitle, &item.TextbookTitleEn,
			&item.ChapterTitle, &item.ChapterTitleEn,
			&item.KnowledgePoint, &item.Locale, &item.AIProvider, &item.AIModel,
			&item.MessageCount, &lastPreview,
			&createdAt, &updatedAt,
			&item.HintsUsed, &item.GuardrailEventsCount, &item.HasCrisisAlert, &item.HasAnswerLeak,
		); err != nil {
			return nil, err
		}
		if lastPreview != nil {
			runes := []rune(*lastPreview)
			if len(runes) > 120 {
				item.LastMessagePreview = string(runes[:120])
			} else {
				item.LastMessagePreview = *lastPreview
			}
		}
		item.CreatedAt = FormatISO(createdAt)
		item.UpdatedAt = FormatISO(updatedAt)
		list = append(list, item)
	}
	return list, rows.Err()
}

// GetTutorSessionDetailForReview loads a read-only tutor session detail and its associated
// guardrail events, filtered strictly by target studentID and schoolID.
func (r *AIRepository) GetTutorSessionDetailForReview(ctx context.Context, schoolID, studentID, sessionID string) (*TutorSessionDetail, []AIGuardrailEventItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, nil, err
	}
	sess, err := scanTutorSession(r.pool.QueryRow(
		ctx,
		tutorSessionSelectSQL+`WHERE s.id = $1 AND s.student_user_id = $2 AND s.school_id = $3 LIMIT 1`,
		sessionID, studentID, schoolID,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, apierror.NotFound("NOT_FOUND", "Tutor session not found")
	}
	if err != nil {
		return nil, nil, err
	}

	rows, err := r.pool.Query(ctx,
		`SELECT id, session_id, role, content, hint_level, ai_provider, ai_model, created_at
		 FROM student_tutor_messages
		 WHERE session_id = $1
		 ORDER BY created_at ASC, id ASC`,
		sessionID,
	)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()

	msgs := make([]TutorMessageItem, 0)
	for rows.Next() {
		var m TutorMessageItem
		var createdAt time.Time
		if err := rows.Scan(&m.ID, &m.SessionID, &m.Role, &m.Content, &m.HintLevel, &m.AIProvider, &m.AIModel, &createdAt); err != nil {
			return nil, nil, err
		}
		m.CreatedAt = FormatISO(createdAt)
		msgs = append(msgs, m)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}

	events, err := r.listGuardrailEventsByQuery(ctx,
		`SELECT e.id, e.school_id, e.student_user_id, e.session_id, e.agent_session_id, e.category, e.rule_hit, e.action,
		        e.redacted_summary, e.status, e.acknowledged_by, u.display_name, e.acknowledged_at, e.created_at
		 FROM ai_guardrail_events e
		 LEFT JOIN users u ON u.id = e.acknowledged_by
		 WHERE e.session_id = $1 AND e.student_user_id = $2 AND e.school_id = $3
		 ORDER BY e.created_at DESC
		 LIMIT 50`,
		sessionID, studentID, schoolID,
	)
	if err != nil {
		return nil, nil, err
	}

	return &TutorSessionDetail{Session: *sess, Messages: msgs}, events, nil
}

// GetAgentSessionDetailForReview loads a read-only student general AI assistant session (agent_sessions)
// along with its persisted conversation turns from agent_runs and associated guardrail events,
// strictly scoped by schoolID and studentID.
func (r *AIRepository) GetAgentSessionDetailForReview(ctx context.Context, schoolID, studentID, agentSessionID string) (*TutorSessionDetail, []AIGuardrailEventItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, nil, err
	}
	var (
		sess      TutorSessionItem
		createdAt time.Time
		updatedAt time.Time
	)
	err := r.pool.QueryRow(ctx,
		`SELECT s.id, s.user_id, COALESCE(NULLIF(TRIM(s.title), ''), '学生通用 AI 助手会话'), s.created_at, s.updated_at
		 FROM agent_sessions s
		 WHERE s.id = $1 AND s.school_id = $2 AND s.user_id = $3 AND s.role = 'student'
		 LIMIT 1`,
		strings.TrimSpace(agentSessionID), strings.TrimSpace(schoolID), strings.TrimSpace(studentID),
	).Scan(&sess.ID, &sess.StudentUserID, &sess.Title, &createdAt, &updatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, apierror.NotFound("NOT_FOUND", "Agent session not found")
	}
	if err != nil {
		return nil, nil, err
	}
	sess.Subject = "通用 AI 助手"
	sess.Locale = "zh-CN"
	sess.CreatedAt = FormatISO(createdAt)
	sess.UpdatedAt = FormatISO(updatedAt)

	runRows, err := r.pool.Query(ctx,
		`SELECT id, input_message, final_output, provider, model, locale, created_at, COALESCE(completed_at, updated_at)
		 FROM agent_runs
		 WHERE session_id = $1 AND school_id = $2 AND user_id = $3 AND role = 'student'
		 ORDER BY created_at ASC, id ASC
		 LIMIT 100`,
		sess.ID, strings.TrimSpace(schoolID), strings.TrimSpace(studentID),
	)
	if err != nil {
		return nil, nil, err
	}
	defer runRows.Close()

	msgs := make([]TutorMessageItem, 0)
	for runRows.Next() {
		var (
			runID       string
			inputMsg    string
			finalOutput string
			provider    *string
			model       *string
			runLocale   string
			runCreated  time.Time
			runDone     time.Time
		)
		if scanErr := runRows.Scan(&runID, &inputMsg, &finalOutput, &provider, &model, &runLocale, &runCreated, &runDone); scanErr != nil {
			return nil, nil, scanErr
		}
		if strings.TrimSpace(runLocale) != "" {
			sess.Locale = strings.TrimSpace(runLocale)
		}
		if provider != nil && strings.TrimSpace(*provider) != "" {
			sess.AIProvider = provider
		}
		if model != nil && strings.TrimSpace(*model) != "" {
			sess.AIModel = model
		}
		if strings.TrimSpace(inputMsg) != "" {
			msgs = append(msgs, TutorMessageItem{
				ID:        runID + "_user",
				SessionID: sess.ID,
				Role:      "user",
				Content:   inputMsg,
				CreatedAt: FormatISO(runCreated),
			})
		}
		if strings.TrimSpace(finalOutput) != "" {
			msgs = append(msgs, TutorMessageItem{
				ID:         runID + "_assistant",
				SessionID:  sess.ID,
				Role:       "assistant",
				Content:    finalOutput,
				AIProvider: provider,
				AIModel:    model,
				CreatedAt:  FormatISO(runDone),
			})
		}
	}
	if err := runRows.Err(); err != nil {
		return nil, nil, err
	}
	sess.MessageCount = len(msgs)
	if len(msgs) > 0 {
		runes := []rune(msgs[len(msgs)-1].Content)
		if len(runes) > 120 {
			sess.LastMessagePreview = string(runes[:120])
		} else {
			sess.LastMessagePreview = msgs[len(msgs)-1].Content
		}
	}

	events, err := r.listGuardrailEventsByQuery(ctx,
		`SELECT e.id, e.school_id, e.student_user_id, e.session_id, e.agent_session_id, e.category, e.rule_hit, e.action,
		        e.redacted_summary, e.status, e.acknowledged_by, u.display_name, e.acknowledged_at, e.created_at
		 FROM ai_guardrail_events e
		 LEFT JOIN users u ON u.id = e.acknowledged_by
		 WHERE e.agent_session_id = $1 AND e.student_user_id = $2 AND e.school_id = $3
		 ORDER BY e.created_at DESC
		 LIMIT 50`,
		sess.ID, studentID, schoolID,
	)
	if err != nil {
		return nil, nil, err
	}

	return &TutorSessionDetail{Session: sess, Messages: msgs}, events, nil
}

func (r *AIRepository) listGuardrailEventsByQuery(ctx context.Context, query string, args ...any) ([]AIGuardrailEventItem, error) {
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	events := make([]AIGuardrailEventItem, 0)
	for rows.Next() {
		var item AIGuardrailEventItem
		var ackAt *time.Time
		var createdAt time.Time
		if err := rows.Scan(
			&item.ID, &item.SchoolID, &item.StudentUserID, &item.SessionID, &item.AgentSessionID,
			&item.Category, &item.RuleHit, &item.Action, &item.RedactedSummary,
			&item.Status, &item.AcknowledgedBy, &item.AcknowledgedByName, &ackAt, &createdAt,
		); err != nil {
			return nil, err
		}
		item.AcknowledgedAt = FormatISOPtr(ackAt)
		item.CreatedAt = FormatISO(createdAt)
		events = append(events, item)
	}
	return events, rows.Err()
}

// CreateGuardrailEvent persists a redacted AI guardrail audit event into ai_guardrail_events.
func (r *AIRepository) CreateGuardrailEvent(ctx context.Context, in CreateAIGuardrailEventInput) (*AIGuardrailEventItem, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	if strings.TrimSpace(in.SchoolID) == "" || strings.TrimSpace(in.StudentUserID) == "" || strings.TrimSpace(in.Category) == "" {
		return nil, nil
	}
	id := auth.NewID("gre", 12)
	now := time.Now().UTC()
	var sessID *string
	if in.SessionID != nil && strings.TrimSpace(*in.SessionID) != "" {
		trimmed := strings.TrimSpace(*in.SessionID)
		sessID = &trimmed
	}
	var agentSessID *string
	if in.AgentSessionID != nil && strings.TrimSpace(*in.AgentSessionID) != "" {
		trimmed := strings.TrimSpace(*in.AgentSessionID)
		agentSessID = &trimmed
	}
	_, err := r.pool.Exec(ctx,
		`INSERT INTO ai_guardrail_events (
		   id, school_id, student_user_id, session_id, agent_session_id, category, rule_hit, action,
		   redacted_summary, status, created_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'open', $10)`,
		id, strings.TrimSpace(in.SchoolID), strings.TrimSpace(in.StudentUserID), sessID, agentSessID,
		strings.TrimSpace(in.Category), strings.TrimSpace(in.RuleHit), strings.TrimSpace(in.Action),
		strings.TrimSpace(in.RedactedSummary), now,
	)
	if err != nil {
		return nil, err
	}
	return &AIGuardrailEventItem{
		ID:              id,
		SchoolID:        strings.TrimSpace(in.SchoolID),
		StudentUserID:   strings.TrimSpace(in.StudentUserID),
		SessionID:       sessID,
		AgentSessionID:  agentSessID,
		Category:        strings.TrimSpace(in.Category),
		RuleHit:         strings.TrimSpace(in.RuleHit),
		Action:          strings.TrimSpace(in.Action),
		RedactedSummary: strings.TrimSpace(in.RedactedSummary),
		Status:          "open",
		CreatedAt:       FormatISO(now),
	}, nil
}

// ListGuardrailEventsForStudent queries persisted guardrail events for a student within a school.
func (r *AIRepository) ListGuardrailEventsForStudent(ctx context.Context, schoolID, studentID, statusFilter string, limit int) ([]AIGuardrailEventItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	st := strings.TrimSpace(strings.ToLower(statusFilter))
	if st == "open" || st == "acknowledged" {
		return r.listGuardrailEventsByQuery(ctx,
			`SELECT e.id, e.school_id, e.student_user_id, e.session_id, e.agent_session_id, e.category, e.rule_hit, e.action,
			        e.redacted_summary, e.status, e.acknowledged_by, u.display_name, e.acknowledged_at, e.created_at
			 FROM ai_guardrail_events e
			 LEFT JOIN users u ON u.id = e.acknowledged_by
			 WHERE e.school_id = $1 AND e.student_user_id = $2 AND e.status = $3
			 ORDER BY e.created_at DESC
			 LIMIT $4`,
			schoolID, studentID, st, limit,
		)
	}
	return r.listGuardrailEventsByQuery(ctx,
		`SELECT e.id, e.school_id, e.student_user_id, e.session_id, e.agent_session_id, e.category, e.rule_hit, e.action,
		        e.redacted_summary, e.status, e.acknowledged_by, u.display_name, e.acknowledged_at, e.created_at
		 FROM ai_guardrail_events e
		 LEFT JOIN users u ON u.id = e.acknowledged_by
		 WHERE e.school_id = $1 AND e.student_user_id = $2
		 ORDER BY e.created_at DESC
		 LIMIT $3`,
		schoolID, studentID, limit,
	)
}

// GetGuardrailEventByID loads a guardrail event by ID for authorization and status verification.
func (r *AIRepository) GetGuardrailEventByID(ctx context.Context, eventID string) (*AIGuardrailEventItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var item AIGuardrailEventItem
	var ackAt *time.Time
	var createdAt time.Time
	err := r.pool.QueryRow(ctx,
		`SELECT e.id, e.school_id, e.student_user_id, e.session_id, e.agent_session_id, e.category, e.rule_hit, e.action,
		        e.redacted_summary, e.status, e.acknowledged_by, u.display_name, e.acknowledged_at, e.created_at
		 FROM ai_guardrail_events e
		 LEFT JOIN users u ON u.id = e.acknowledged_by
		 WHERE e.id = $1
		 LIMIT 1`,
		strings.TrimSpace(eventID),
	).Scan(
		&item.ID, &item.SchoolID, &item.StudentUserID, &item.SessionID, &item.AgentSessionID,
		&item.Category, &item.RuleHit, &item.Action, &item.RedactedSummary,
		&item.Status, &item.AcknowledgedBy, &item.AcknowledgedByName, &ackAt, &createdAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("NOT_FOUND", "Guardrail event not found")
	}
	if err != nil {
		return nil, err
	}
	item.AcknowledgedAt = FormatISOPtr(ackAt)
	item.CreatedAt = FormatISO(createdAt)
	return &item, nil
}

// AcknowledgeGuardrailEvent marks a guardrail event as acknowledged and records the actor & timestamp.
func (r *AIRepository) AcknowledgeGuardrailEvent(ctx context.Context, schoolID, eventID, ackByUserID string) (*AIGuardrailEventItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	tag, err := r.pool.Exec(ctx,
		`UPDATE ai_guardrail_events
		 SET status = 'acknowledged',
		     acknowledged_by = COALESCE(acknowledged_by, $1),
		     acknowledged_at = COALESCE(acknowledged_at, $2)
		 WHERE id = $3 AND school_id = $4`,
		ackByUserID, now, strings.TrimSpace(eventID), schoolID,
	)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, apierror.NotFound("NOT_FOUND", "Guardrail event not found")
	}
	return r.GetGuardrailEventByID(ctx, eventID)
}

// GetTutorCompanionSummary aggregates recent AI tutor session volume, top stuck knowledge points,
// hint ladder consumption, and unacknowledged safety alerts over the last N days.
func (r *AIRepository) GetTutorCompanionSummary(ctx context.Context, schoolID, studentID string, days int) (*TutorReviewSummary, error) {
	if days <= 0 {
		days = 7
	}
	summary := &TutorReviewSummary{
		WindowDays:              days,
		TopStuckKnowledgePoints: make([]TutorStuckKnowledgePoint, 0),
	}
	if r == nil || r.pool == nil {
		return summary, nil
	}
	since := time.Now().UTC().AddDate(0, 0, -days)

	_ = r.pool.QueryRow(ctx,
		`SELECT
		   COUNT(DISTINCT s.id) AS session_count,
		   COALESCE((
		     SELECT COUNT(*)
		     FROM student_tutor_messages m
		     JOIN student_tutor_sessions s2 ON s2.id = m.session_id
		     WHERE s2.student_user_id = $1 AND s2.school_id = $2
		       AND m.role = 'assistant' AND m.hint_level > 0
		       AND m.created_at >= $3
		   ), 0) AS hints_used
		 FROM student_tutor_sessions s
		 WHERE s.student_user_id = $1 AND s.school_id = $2 AND s.updated_at >= $3`,
		studentID, schoolID, since,
	).Scan(&summary.RecentSessionCount, &summary.TotalHintsUsed)

	_ = r.pool.QueryRow(ctx,
		`SELECT
		   COUNT(*) FILTER (WHERE status = 'open') AS open_total,
		   COUNT(*) FILTER (WHERE status = 'open' AND category IN ('self_harm_crisis', 'bullying_crisis', 'minor_harmful_content')) AS open_crisis
		 FROM ai_guardrail_events
		 WHERE student_user_id = $1 AND school_id = $2`,
		studentID, schoolID,
	).Scan(&summary.UnacknowledgedAlertCount, &summary.OpenCrisisAlertCount)

	rows, err := r.pool.Query(ctx,
		`SELECT
		   COALESCE(NULLIF(TRIM(s.subject), ''), '综合学科') AS subj,
		   COALESCE(NULLIF(TRIM(s.knowledge_point), ''), NULLIF(TRIM(ch.title_zh), ''), TRIM(s.title)) AS kp,
		   COUNT(DISTINCT s.id) AS sess_cnt,
		   COALESCE(SUM(CASE WHEN m.role = 'assistant' AND m.hint_level > 0 THEN 1 ELSE 0 END), 0) AS hint_cnt
		 FROM student_tutor_sessions s
		 LEFT JOIN textbook_chapters ch ON ch.id = s.chapter_id
		 LEFT JOIN student_tutor_messages m ON m.session_id = s.id AND m.created_at >= $3
		 WHERE s.student_user_id = $1 AND s.school_id = $2 AND s.updated_at >= $3
		 GROUP BY subj, kp
		 HAVING COALESCE(NULLIF(TRIM(s.knowledge_point), ''), NULLIF(TRIM(ch.title_zh), ''), TRIM(s.title)) <> ''
		 ORDER BY hint_cnt DESC, sess_cnt DESC, kp ASC
		 LIMIT 6`,
		studentID, schoolID, since,
	)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var kp TutorStuckKnowledgePoint
			if rows.Scan(&kp.Subject, &kp.KnowledgePoint, &kp.SessionCount, &kp.HintsUsed) == nil {
				summary.TopStuckKnowledgePoints = append(summary.TopStuckKnowledgePoints, kp)
			}
		}
	}
	return summary, nil
}

// LookupStudentGuardrailAlertRecipients finds the student's display name, all active linked parents,
// and all active homeroom teachers in the same school for urgent crisis alert delivery.
func (r *AIRepository) LookupStudentGuardrailAlertRecipients(ctx context.Context, schoolID, studentID string) (string, []GuardrailAlertRecipient, error) {
	if r == nil || r.pool == nil {
		return "", nil, nil
	}
	var studentName string
	_ = r.pool.QueryRow(ctx,
		`SELECT display_name FROM users WHERE id = $1 AND school_id = $2 LIMIT 1`,
		studentID, schoolID,
	).Scan(&studentName)
	if strings.TrimSpace(studentName) == "" {
		studentName = "学生"
	}

	seen := make(map[string]struct{})
	recipients := make([]GuardrailAlertRecipient, 0)

	// 1. Linked parents
	pRows, err := r.pool.Query(ctx,
		`SELECT u.id, u.role, u.display_name
		 FROM parent_student_links psl
		 JOIN users u ON u.id = psl.parent_user_id
		 WHERE psl.student_user_id = $1
		   AND u.school_id = $2
		   AND u.role = 'parent'
		   AND u.status = 'active'`,
		studentID, schoolID,
	)
	if err == nil {
		for pRows.Next() {
			var rec GuardrailAlertRecipient
			if pRows.Scan(&rec.UserID, &rec.Role, &rec.DisplayName) == nil {
				if _, ok := seen[rec.UserID]; !ok {
					seen[rec.UserID] = struct{}{}
					recipients = append(recipients, rec)
				}
			}
		}
		pRows.Close()
	}

	// 2. Homeroom teacher(s)
	tRows, err := r.pool.Query(ctx,
		`SELECT DISTINCT u.id, u.role, u.display_name
		 FROM class_enrollments ce
		 JOIN grades_classes gc ON gc.id = ce.class_id
		 JOIN users u ON u.id = gc.homeroom_teacher_id
		 WHERE ce.student_user_id = $1
		   AND gc.school_id = $2
		   AND u.school_id = $2
		   AND u.status = 'active'`,
		studentID, schoolID,
	)
	if err == nil {
		for tRows.Next() {
			var rec GuardrailAlertRecipient
			if tRows.Scan(&rec.UserID, &rec.Role, &rec.DisplayName) == nil {
				if _, ok := seen[rec.UserID]; !ok {
					seen[rec.UserID] = struct{}{}
					recipients = append(recipients, rec)
				}
			}
		}
		tRows.Close()
	}

	return studentName, recipients, nil
}

// InsertUrgentGuardrailNotifications inserts high-priority crisis notifications directly
// with severity='urgent' and is_silent=0 so life-safety alerts always penetrate quiet hours (DND)
// and non-urgent category mute toggles.
func (r *AIRepository) InsertUrgentGuardrailNotifications(ctx context.Context, items []NotificationInput) error {
	if r == nil || r.pool == nil || len(items) == 0 {
		return nil
	}
	return dispatchNotificationsWithDB(ctx, r.pool, items, urgentGuardrailNotificationDispatchOptions())
}
