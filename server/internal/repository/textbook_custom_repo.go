package repository

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

// CreateCustomTextbookRow represents a school-scoped custom textbook record to insert.
type CreateCustomTextbookRow struct {
	ID                   string
	SchoolID             string
	CreatedByUserID      string
	RegionCode           string
	Stage                string
	SchoolSystem         string
	GradeLevel           int
	Semester             string
	SemesterEn           string
	SubjectCode          string
	SubjectZh            string
	SubjectEn            string
	TitleZh              string
	TitleEn              string
	EditionName          string
	Publisher            string
	RevisionYear         int
	CurriculumStandardZh string
	CurriculumStandardEn string
	PDFSourceType        string
	PDFSourceID          string
	PDFFilename          string
	PDFFileSize          int64
	CoverAccent          string
	RevisionLabel        string
}

// TextbookChapterUpsertRow represents a normalized unit or section row for batch materialization.
type TextbookChapterUpsertRow struct {
	ID                 string
	ParentID           *string
	SortOrder          int
	NodeType           string // "unit" | "section"
	Code               string
	TitleZh            string
	TitleEn            string
	LearningObjectives string
	KeyPoints          []string
	CurriculumStandard string
	StartPage          *int
	EndPage            *int
}

// CreateCustomTextbook inserts a new school-scoped custom textbook and returns its hydrated metadata.
func (r *TextbookRepository) CreateCustomTextbook(ctx context.Context, row CreateCustomTextbookRow) (*TextbookItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var regionExists bool
	if err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS (SELECT 1 FROM curriculum_regions WHERE code = $1)`,
		row.RegionCode,
	).Scan(&regionExists); err != nil {
		return nil, apierror.Internal("Failed to verify curriculum region")
	}
	if !regionExists {
		return nil, apierror.BadRequest("INVALID_REGION", "Unknown curriculum region code")
	}

	now := time.Now().UTC()
	if _, err := r.pool.Exec(
		ctx,
		`INSERT INTO textbooks (
		   id, region_code, stage, school_system, grade_level, semester, semester_en,
		   subject_code, subject_zh, subject_en, title_zh, title_en,
		   edition_name, publisher, revision_year, curriculum_standard_zh, curriculum_standard_en,
		   pdf_source_type, pdf_source_id, pdf_filename, pdf_file_size,
		   cover_accent, revision_label, school_id, created_by_user_id, created_at
		 ) VALUES (
		   $1, $2, $3, $4, $5, $6, $7,
		   $8, $9, $10, $11, $12,
		   $13, $14, $15, $16, $17,
		   $18, $19, $20, $21,
		   $22, $23, $24, $25, $26
		 )`,
		row.ID, row.RegionCode, row.Stage, row.SchoolSystem, row.GradeLevel, row.Semester, row.SemesterEn,
		row.SubjectCode, row.SubjectZh, row.SubjectEn, row.TitleZh, row.TitleEn,
		row.EditionName, row.Publisher, row.RevisionYear, row.CurriculumStandardZh, row.CurriculumStandardEn,
		row.PDFSourceType, row.PDFSourceID, row.PDFFilename, row.PDFFileSize,
		row.CoverAccent, row.RevisionLabel, row.SchoolID, row.CreatedByUserID, now,
	); err != nil {
		return nil, apierror.Internal("Failed to create custom textbook")
	}

	tb, _, _, err := r.GetTextbookDetailForSchool(ctx, row.SchoolID, row.ID)
	if err != nil {
		return nil, err
	}
	return tb, nil
}

// GetTextbookOwnership returns the school_id and created_by_user_id of a textbook.
func (r *TextbookRepository) GetTextbookOwnership(ctx context.Context, textbookID string) (*string, *string, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, nil, err
	}
	var schoolID, createdBy *string
	err := r.pool.QueryRow(
		ctx,
		`SELECT school_id, created_by_user_id FROM textbooks WHERE id = $1 LIMIT 1`,
		textbookID,
	).Scan(&schoolID, &createdBy)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
		}
		return nil, nil, apierror.Internal("Failed to check textbook ownership")
	}
	return schoolID, createdBy, nil
}

// ListTextbookChapterIDs returns the set of existing chapter IDs belonging to textbookID.
func (r *TextbookRepository) ListTextbookChapterIDs(ctx context.Context, textbookID string) (map[string]struct{}, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id FROM textbook_chapters WHERE textbook_id = $1`,
		textbookID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to load textbook chapter IDs")
	}
	defer rows.Close()

	ids := make(map[string]struct{})
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, apierror.Internal("Failed to scan textbook chapter ID")
		}
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			ids[trimmed] = struct{}{}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to iterate textbook chapter IDs")
	}
	return ids, nil
}

// GetCustomTextbookAuditSnapshot returns non-sensitive metadata for a custom textbook prior to deletion.
func (r *TextbookRepository) GetCustomTextbookAuditSnapshot(ctx context.Context, textbookID string) (map[string]any, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		id, titleZh, titleEn, subjectCode, subjectZh string
		stage, semester, editionName, publisher      string
		pdfFilename                                  string
		gradeLevel, revisionYear                     int
		schoolID, createdBy                          *string
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, created_by_user_id,
		        COALESCE(title_zh, ''), COALESCE(title_en, ''),
		        COALESCE(subject_code, ''), COALESCE(subject_zh, ''),
		        COALESCE(stage, ''), COALESCE(grade_level, 0), COALESCE(semester, ''),
		        COALESCE(edition_name, ''), COALESCE(publisher, ''), COALESCE(revision_year, 0),
		        COALESCE(pdf_filename, '')
		 FROM textbooks
		 WHERE id = $1
		 LIMIT 1`,
		textbookID,
	).Scan(
		&id, &schoolID, &createdBy,
		&titleZh, &titleEn,
		&subjectCode, &subjectZh,
		&stage, &gradeLevel, &semester,
		&editionName, &publisher, &revisionYear,
		&pdfFilename,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, apierror.Internal("Failed to load custom textbook audit snapshot")
	}
	snap := map[string]any{
		"textbookId":   id,
		"titleZh":      strings.TrimSpace(titleZh),
		"subjectCode":  strings.TrimSpace(subjectCode),
		"subjectZh":    strings.TrimSpace(subjectZh),
		"stage":        strings.TrimSpace(stage),
		"gradeLevel":   gradeLevel,
		"semester":     strings.TrimSpace(semester),
		"editionName":  strings.TrimSpace(editionName),
		"publisher":    strings.TrimSpace(publisher),
		"revisionYear": revisionYear,
	}
	if strings.TrimSpace(titleEn) != "" {
		snap["titleEn"] = strings.TrimSpace(titleEn)
	}
	if schoolID != nil && strings.TrimSpace(*schoolID) != "" {
		snap["schoolId"] = strings.TrimSpace(*schoolID)
	}
	if createdBy != nil && strings.TrimSpace(*createdBy) != "" {
		snap["createdByUserId"] = strings.TrimSpace(*createdBy)
	}
	if strings.TrimSpace(pdfFilename) != "" {
		snap["pdfFilename"] = strings.TrimSpace(pdfFilename)
	}
	return snap, nil
}

// DeleteCustomTextbook removes a school-owned custom textbook (strictly scoped to school_id).
func (r *TextbookRepository) DeleteCustomTextbook(ctx context.Context, schoolID, textbookID string) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	tag, err := r.pool.Exec(
		ctx,
		`DELETE FROM textbooks WHERE id = $1 AND school_id = $2`,
		textbookID, schoolID,
	)
	if err != nil {
		return apierror.Internal("Failed to delete custom textbook")
	}
	if tag.RowsAffected() == 0 {
		return apierror.NotFound("NOT_FOUND", "Custom textbook not found")
	}
	return nil
}

// UpdateTextbookPDFSource attaches or updates the PDF source metadata for a school-owned textbook.
func (r *TextbookRepository) UpdateTextbookPDFSource(
	ctx context.Context,
	schoolID, textbookID, sourceType, sourceID, filename string,
	fileSize int64,
) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	_, err := r.pool.Exec(
		ctx,
		`UPDATE textbooks
		 SET pdf_source_type = $1,
		     pdf_source_id = $2,
		     pdf_filename = $3,
		     pdf_file_size = $4
		 WHERE id = $5 AND school_id = $6`,
		sourceType, sourceID, filename, fileSize, textbookID, schoolID,
	)
	if err != nil {
		return apierror.Internal("Failed to update textbook PDF source")
	}
	return nil
}

// ReplaceTextbookChaptersAndSyncKG upserts the provided two-level chapter tree for textbookID,
// prunes removed chapters, and idempotently derives knowledge_nodes (id = 'kn_' || chapter_id)
// plus sequential unit & parent-child knowledge_edges.
func (r *TextbookRepository) ReplaceTextbookChaptersAndSyncKG(
	ctx context.Context,
	textbookID string,
	rows []TextbookChapterUpsertRow,
) ([]TextbookChapter, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if err := validateChapterBatchIntegrity(rows); err != nil {
		return nil, err
	}

	if err := WithTxInternal(
		ctx,
		r.pool,
		"Failed to begin chapter materialization transaction",
		"Failed to commit chapter materialization",
		func(tx pgx.Tx) error {
			return replaceTextbookChaptersAndSyncKGTx(ctx, tx, textbookID, rows)
		},
	); err != nil {
		return nil, err
	}

	_, _, flat, err := r.GetTextbookDetail(ctx, textbookID)
	if err != nil {
		// Fall back to direct chapter load if textbook is school-scoped.
		rowsOut, qErr := r.loadTextbookChaptersFlat(ctx, textbookID)
		if qErr != nil {
			return nil, qErr
		}
		return rowsOut, nil
	}
	return flat, nil
}

func validateChapterBatchIntegrity(rows []TextbookChapterUpsertRow) error {
	seenIDs := make(map[string]struct{}, len(rows))
	unitIDs := make(map[string]struct{}, len(rows))
	for _, ch := range rows {
		id := strings.TrimSpace(ch.ID)
		if id == "" {
			return apierror.BadRequest("VALIDATION_ERROR", "Chapter id is required")
		}
		if _, dup := seenIDs[id]; dup {
			return apierror.BadRequest("VALIDATION_ERROR", "Duplicate chapter id in batch")
		}
		seenIDs[id] = struct{}{}
		if ch.ParentID == nil || strings.TrimSpace(*ch.ParentID) == "" {
			unitIDs[id] = struct{}{}
		}
	}
	for _, ch := range rows {
		if ch.ParentID == nil || strings.TrimSpace(*ch.ParentID) == "" {
			continue
		}
		pid := strings.TrimSpace(*ch.ParentID)
		id := strings.TrimSpace(ch.ID)
		if pid == id {
			return apierror.Forbidden("FORBIDDEN", "Parent chapter does not belong to this textbook")
		}
		if _, ok := unitIDs[pid]; !ok {
			return apierror.Forbidden("FORBIDDEN", "Parent chapter does not belong to this textbook")
		}
	}
	return nil
}

func replaceTextbookChaptersAndSyncKGTx(
	ctx context.Context,
	tx pgx.Tx,
	textbookID string,
	rows []TextbookChapterUpsertRow,
) error {
	var (
		subjCode, subjZh, subjEn, stage, tbTitleZh string
		gradeLevel                                 int
		schoolID                                   *string
	)
	if err := tx.QueryRow(
		ctx,
		`SELECT subject_code, subject_zh, subject_en, stage, grade_level, title_zh, school_id
		 FROM textbooks
		 WHERE id = $1
		 LIMIT 1`,
		textbookID,
	).Scan(&subjCode, &subjZh, &subjEn, &stage, &gradeLevel, &tbTitleZh, &schoolID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound("NOT_FOUND", "Textbook not found")
		}
		return apierror.Internal("Failed to load textbook metadata")
	}
	if schoolID == nil || strings.TrimSpace(*schoolID) == "" {
		return apierror.Forbidden("FORBIDDEN", "Built-in textbook chapters cannot be modified")
	}

	keepIDs := make([]string, 0, len(rows))
	units := make([]TextbookChapterUpsertRow, 0, len(rows))
	sections := make([]TextbookChapterUpsertRow, 0, len(rows))
	for _, ch := range rows {
		keepIDs = append(keepIDs, ch.ID)
		if ch.ParentID == nil || strings.TrimSpace(*ch.ParentID) == "" {
			units = append(units, ch)
		} else {
			sections = append(sections, ch)
		}
	}

	// Pass 1: Batch upsert units (parent_id IS NULL) first so section FK parent_id always exists.
	if err := upsertChapterRowsTx(ctx, tx, textbookID, units); err != nil {
		return err
	}
	// Pass 2: Batch upsert sections (parent_id IS NOT NULL).
	if err := upsertChapterRowsTx(ctx, tx, textbookID, sections); err != nil {
		return err
	}

	// Prune chapters removed by the edit while preserving unchanged chapter IDs.
	if len(keepIDs) > 0 {
		if _, err := tx.Exec(
			ctx,
			`DELETE FROM textbook_chapters WHERE textbook_id = $1 AND NOT (id = ANY($2))`,
			textbookID, keepIDs,
		); err != nil {
			return apierror.Internal("Failed to prune removed textbook chapters")
		}
	} else {
		if _, err := tx.Exec(ctx, `DELETE FROM textbook_chapters WHERE textbook_id = $1`, textbookID); err != nil {
			return apierror.Internal("Failed to clear textbook chapters")
		}
		return nil
	}

	// Idempotently derive knowledge_nodes (id = 'kn_' || chapter_id) and prerequisite edges in batch.
	nodeIDs := make([]string, 0, len(rows))
	nameZhs := make([]string, 0, len(rows))
	nameEns := make([]string, 0, len(rows))
	chapterIDs := make([]string, 0, len(rows))
	descriptions := make([]string, 0, len(rows))

	edgeIDs := make([]string, 0, len(rows))
	edgeSources := make([]string, 0, len(rows))
	edgeTargets := make([]string, 0, len(rows))
	edgeWeights := make([]float64, 0, len(rows))

	var prevUnitNodeID string
	for _, ch := range rows {
		nodeID := "kn_" + ch.ID
		titleEn := strings.TrimSpace(ch.TitleEn)
		if titleEn == "" {
			titleEn = ch.TitleZh
		}
		desc := strings.TrimSpace(ch.LearningObjectives)
		if desc == "" {
			desc = tbTitleZh + " · " + ch.TitleZh
		}
		nodeIDs = append(nodeIDs, nodeID)
		nameZhs = append(nameZhs, ch.TitleZh)
		nameEns = append(nameEns, titleEn)
		chapterIDs = append(chapterIDs, ch.ID)
		descriptions = append(descriptions, desc)

		if ch.ParentID == nil || strings.TrimSpace(*ch.ParentID) == "" {
			if prevUnitNodeID != "" && prevUnitNodeID != nodeID {
				edgeIDs = append(edgeIDs, "ke_seq_"+ch.ID)
				edgeSources = append(edgeSources, prevUnitNodeID)
				edgeTargets = append(edgeTargets, nodeID)
				edgeWeights = append(edgeWeights, 0.85)
			}
			prevUnitNodeID = nodeID
		} else {
			parentNodeID := "kn_" + strings.TrimSpace(*ch.ParentID)
			if parentNodeID != nodeID {
				edgeIDs = append(edgeIDs, "ke_sec_"+ch.ID)
				edgeSources = append(edgeSources, parentNodeID)
				edgeTargets = append(edgeTargets, nodeID)
				edgeWeights = append(edgeWeights, 0.95)
			}
		}
	}

	if _, err := tx.Exec(
		ctx,
		`INSERT INTO knowledge_nodes (
		   id, subject_code, subject_zh, subject_en, name_zh, name_en,
		   stage, grade_level, textbook_id, chapter_id, difficulty, description
		 )
		 SELECT
		   v.id, $1, $2, $3, v.name_zh, v.name_en,
		   $4, $5, $6, v.chapter_id, 'medium', v.description
		 FROM UNNEST(
		   $7::text[], $8::text[], $9::text[], $10::text[], $11::text[]
		 ) AS v(id, name_zh, name_en, chapter_id, description)
		 ON CONFLICT (id) DO NOTHING`,
		subjCode, subjZh, subjEn, stage, gradeLevel, textbookID,
		nodeIDs, nameZhs, nameEns, chapterIDs, descriptions,
	); err != nil {
		return apierror.Internal("Failed to derive knowledge node for chapter")
	}

	if len(edgeIDs) > 0 {
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO knowledge_edges (id, source_node_id, target_node_id, relation_type, weight)
			 SELECT v.id, v.source_node_id, v.target_node_id, 'prerequisite', v.weight
			 FROM UNNEST(
			   $1::text[], $2::text[], $3::text[], $4::double precision[]
			 ) AS v(id, source_node_id, target_node_id, weight)
			 ON CONFLICT (source_node_id, target_node_id) DO NOTHING`,
			edgeIDs, edgeSources, edgeTargets, edgeWeights,
		); err != nil {
			return apierror.Internal("Failed to create knowledge edges")
		}
	}

	return nil
}

func upsertChapterRowsTx(ctx context.Context, tx pgx.Tx, textbookID string, batch []TextbookChapterUpsertRow) error {
	if len(batch) == 0 {
		return nil
	}

	n := len(batch)
	ids := make([]string, n)
	parentIDs := make([]*string, n)
	sortOrders := make([]int, n)
	nodeTypes := make([]string, n)
	codes := make([]string, n)
	titleZhs := make([]string, n)
	titleEns := make([]string, n)
	learningObjectives := make([]string, n)
	keyPointsJSONs := make([]string, n)
	curriculumStandards := make([]string, n)
	startPages := make([]*int, n)
	endPages := make([]*int, n)

	for i, ch := range batch {
		kp := ch.KeyPoints
		if kp == nil {
			kp = make([]string, 0)
		}
		kpJSON, _ := json.Marshal(kp)

		nodeType := ch.NodeType
		if nodeType != "section" {
			nodeType = "unit"
		}
		titleEn := strings.TrimSpace(ch.TitleEn)
		if titleEn == "" {
			titleEn = ch.TitleZh
		}

		var parentID *string
		if ch.ParentID != nil {
			if trimmed := strings.TrimSpace(*ch.ParentID); trimmed != "" {
				p := trimmed
				parentID = &p
			}
		}

		ids[i] = ch.ID
		parentIDs[i] = parentID
		sortOrders[i] = ch.SortOrder
		nodeTypes[i] = nodeType
		codes[i] = ch.Code
		titleZhs[i] = ch.TitleZh
		titleEns[i] = titleEn
		learningObjectives[i] = ch.LearningObjectives
		keyPointsJSONs[i] = string(kpJSON)
		curriculumStandards[i] = ch.CurriculumStandard
		startPages[i] = ch.StartPage
		endPages[i] = ch.EndPage
	}

	tag, err := tx.Exec(
		ctx,
		`INSERT INTO textbook_chapters (
		   id, textbook_id, parent_id, sort_order, node_type, code,
		   title_zh, title_en, learning_objectives, key_points_json,
		   curriculum_standard, start_page, end_page
		 )
		 SELECT
		   v.id, $1, v.parent_id, v.sort_order, v.node_type, v.code,
		   v.title_zh, v.title_en, v.learning_objectives, v.key_points_json,
		   v.curriculum_standard, v.start_page, v.end_page
		 FROM UNNEST(
		   $2::text[], $3::text[], $4::int[], $5::text[], $6::text[],
		   $7::text[], $8::text[], $9::text[], $10::text[], $11::text[],
		   $12::int[], $13::int[]
		 ) AS v(
		   id, parent_id, sort_order, node_type, code,
		   title_zh, title_en, learning_objectives, key_points_json,
		   curriculum_standard, start_page, end_page
		 )
		 ON CONFLICT (id) DO UPDATE SET
		   parent_id           = EXCLUDED.parent_id,
		   sort_order          = EXCLUDED.sort_order,
		   node_type           = EXCLUDED.node_type,
		   code                = EXCLUDED.code,
		   title_zh            = EXCLUDED.title_zh,
		   title_en            = EXCLUDED.title_en,
		   learning_objectives = EXCLUDED.learning_objectives,
		   key_points_json     = EXCLUDED.key_points_json,
		   curriculum_standard = EXCLUDED.curriculum_standard,
		   start_page          = EXCLUDED.start_page,
		   end_page            = EXCLUDED.end_page
		 WHERE textbook_chapters.textbook_id = EXCLUDED.textbook_id`,
		textbookID, ids, parentIDs, sortOrders, nodeTypes, codes,
		titleZhs, titleEns, learningObjectives, keyPointsJSONs,
		curriculumStandards, startPages, endPages,
	)
	if err != nil {
		return apierror.Internal("Failed to save textbook chapter")
	}
	if tag.RowsAffected() != int64(len(batch)) {
		return apierror.Forbidden("FORBIDDEN", "Chapter does not belong to this textbook")
	}
	return nil
}

func (r *TextbookRepository) loadTextbookChaptersFlat(ctx context.Context, textbookID string) ([]TextbookChapter, error) {
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, textbook_id, parent_id, sort_order, node_type, code, title_zh, title_en,
		        learning_objectives, key_points_json, curriculum_standard, start_page, end_page
		 FROM textbook_chapters
		 WHERE textbook_id = $1
		 ORDER BY sort_order ASC, id ASC`,
		textbookID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to load textbook chapters")
	}
	defer rows.Close()
	flat := make([]TextbookChapter, 0)
	for rows.Next() {
		var ch TextbookChapter
		var kpJSON string
		if rows.Scan(
			&ch.ID, &ch.TextbookID, &ch.ParentID, &ch.SortOrder, &ch.NodeType, &ch.Code,
			&ch.TitleZh, &ch.TitleEn, &ch.LearningObjectives, &kpJSON, &ch.CurriculumStandard,
			&ch.StartPage, &ch.EndPage,
		) == nil {
			ch.KeyPoints = make([]string, 0)
			_ = json.Unmarshal([]byte(kpJSON), &ch.KeyPoints)
			if ch.KeyPoints == nil {
				ch.KeyPoints = make([]string, 0)
			}
			ch.Children = make([]TextbookChapter, 0)
			flat = append(flat, ch)
		}
	}
	return flat, nil
}

// RecomputeDocumentChunkChapters updates textbook_document_chunks.chapter_id for all
// non-deleted documents belonging to schoolID + textbookID using the provided page->chapter resolver.
func (r *TextbookRepository) RecomputeDocumentChunkChapters(
	ctx context.Context,
	schoolID, textbookID string,
	resolve func(pageNumber int) *string,
) (int, error) {
	if err := RequirePool(r.pool); err != nil {
		return 0, err
	}
	if resolve == nil {
		return 0, nil
	}

	type chunkPage struct {
		id         string
		pageNumber int
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT c.id, c.page_number
		 FROM textbook_document_chunks c
		 JOIN textbook_documents d ON d.id = c.document_id
		 WHERE d.school_id = $1 AND d.textbook_id = $2 AND d.deleted_at IS NULL`,
		schoolID, textbookID,
	)
	if err != nil {
		return 0, apierror.Internal("Failed to query textbook document chunks")
	}
	items := make([]chunkPage, 0)
	for rows.Next() {
		var cp chunkPage
		if rows.Scan(&cp.id, &cp.pageNumber) == nil {
			items = append(items, cp)
		}
	}
	rows.Close()
	if len(items) == 0 {
		return 0, nil
	}

	ids := make([]string, len(items))
	chapterIDs := make([]*string, len(items))
	assigned := 0
	for i, it := range items {
		ids[i] = it.id
		cid := resolve(it.pageNumber)
		chapterIDs[i] = cid
		if cid != nil && *cid != "" {
			assigned++
		}
	}

	if err := WithTxInternal(
		ctx,
		r.pool,
		"Failed to begin chunk chapter recompute transaction",
		"Failed to commit chunk chapter recompute",
		func(tx pgx.Tx) error {
			_, execErr := tx.Exec(
				ctx,
				`UPDATE textbook_document_chunks AS c
				 SET chapter_id = v.chapter_id
				 FROM UNNEST($1::text[], $2::text[]) AS v(id, chapter_id)
				 WHERE c.id = v.id`,
				ids, chapterIDs,
			)
			if execErr != nil {
				return apierror.Internal("Failed to update document chunk chapter assignments")
			}
			return nil
		},
	); err != nil {
		return 0, err
	}
	return assigned, nil
}
