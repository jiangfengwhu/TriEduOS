package repository

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

type PaperScanWorksheetRepository struct {
	pool *pgxpool.Pool
}

func NewPaperScanWorksheetRepository(pool *pgxpool.Pool) *PaperScanWorksheetRepository {
	return &PaperScanWorksheetRepository{pool: pool}
}

func (r *PaperScanWorksheetRepository) Pool() *pgxpool.Pool {
	return r.pool
}

// ==================== Paper Scan Batch & Pages ====================

type PaperScanCandidate struct {
	StudentID   string  `json:"studentId"`
	StudentNo   string  `json:"studentNo"`
	DisplayName string  `json:"displayName"`
	Confidence  float64 `json:"confidence"`
	MatchReason string  `json:"matchReason"`
}

type PaperScanBatchRecord struct {
	ID            string `json:"id"`
	SchoolID      string `json:"schoolId"`
	ClassID       string `json:"classId"`
	AssignmentID  string `json:"assignmentId"`
	TeacherUserID string `json:"teacherUserId"`
	Status        string `json:"status"`
	TotalPages    int    `json:"totalPages"`
	MatchedCount  int    `json:"matchedCount"`
	ArchivedCount int    `json:"archivedCount"`
	OCRMode       string `json:"ocrMode"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
}

type PaperScanPageRecord struct {
	ID                  string               `json:"id"`
	BatchID             string               `json:"batchId"`
	SchoolID            string               `json:"schoolId"`
	PageIndex           int                  `json:"pageIndex"`
	FileKey             string               `json:"fileKey"`
	Filename            string               `json:"filename"`
	ContentType         string               `json:"contentType"`
	OCRRawText          string               `json:"ocrRawText"`
	DetectedStudentNo   string               `json:"detectedStudentNo"`
	DetectedStudentName string               `json:"detectedStudentName"`
	MatchedStudentID    *string              `json:"matchedStudentId"`
	MatchedStudentName  string               `json:"matchedStudentName,omitempty"`
	MatchedStudentNo    string               `json:"matchedStudentNo,omitempty"`
	MatchStatus         string               `json:"matchStatus"`
	MatchConfidence     float64              `json:"matchConfidence"`
	Candidates          []PaperScanCandidate `json:"candidates"`
	SubmissionID        *string              `json:"submissionId"`
	CreatedAt           string               `json:"createdAt"`
	UpdatedAt           string               `json:"updatedAt"`
}

func (r *PaperScanWorksheetRepository) CreatePaperScanBatchWithPages(
	ctx context.Context,
	batch PaperScanBatchRecord,
	pages []PaperScanPageRecord,
) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	return WithTxInternal(ctx, r.pool, "Failed to start paper scan batch transaction", "Failed to commit paper scan batch", func(tx pgx.Tx) error {
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO paper_scan_batches (
			   id, school_id, class_id, assignment_id, teacher_user_id,
			   status, total_pages, matched_count, archived_count, ocr_mode
			 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
			batch.ID, batch.SchoolID, batch.ClassID, batch.AssignmentID, batch.TeacherUserID,
			batch.Status, batch.TotalPages, batch.MatchedCount, batch.ArchivedCount, batch.OCRMode,
		); err != nil {
			return apierror.Internal("Failed to insert paper scan batch")
		}

		if len(pages) == 0 {
			return nil
		}

		ids := make([]string, len(pages))
		pageIndexes := make([]int32, len(pages))
		fileKeys := make([]string, len(pages))
		filenames := make([]string, len(pages))
		contentTypes := make([]string, len(pages))
		ocrRawTexts := make([]string, len(pages))
		detectedNos := make([]string, len(pages))
		detectedNames := make([]string, len(pages))
		matchedStudentIDs := make([]*string, len(pages))
		matchStatuses := make([]string, len(pages))
		matchConfidences := make([]float64, len(pages))
		candidatesJSONs := make([]string, len(pages))
		submissionIDs := make([]*string, len(pages))

		for i, p := range pages {
			candBytes, _ := json.Marshal(p.Candidates)
			if len(candBytes) == 0 {
				candBytes = []byte("[]")
			}
			ids[i] = p.ID
			pageIndexes[i] = int32(p.PageIndex)
			fileKeys[i] = p.FileKey
			filenames[i] = p.Filename
			contentTypes[i] = p.ContentType
			ocrRawTexts[i] = p.OCRRawText
			detectedNos[i] = p.DetectedStudentNo
			detectedNames[i] = p.DetectedStudentName
			matchedStudentIDs[i] = p.MatchedStudentID
			matchStatuses[i] = p.MatchStatus
			matchConfidences[i] = p.MatchConfidence
			candidatesJSONs[i] = string(candBytes)
			submissionIDs[i] = p.SubmissionID
		}

		if _, err := tx.Exec(
			ctx,
			`INSERT INTO paper_scan_pages (
			   id, batch_id, school_id, page_index, file_key, filename, content_type,
			   ocr_raw_text, detected_student_no, detected_student_name,
			   matched_student_id, match_status, match_confidence, candidates_json, submission_id
			 )
			 SELECT
			   t.id, $1::text, $2::text, t.page_index, t.file_key, t.filename, t.content_type,
			   t.ocr_raw_text, t.detected_student_no, t.detected_student_name,
			   t.matched_student_id, t.match_status, t.match_confidence, t.candidates_json, t.submission_id
			 FROM UNNEST(
			   $3::text[], $4::integer[], $5::text[], $6::text[], $7::text[],
			   $8::text[], $9::text[], $10::text[],
			   $11::text[], $12::text[], $13::double precision[], $14::text[], $15::text[]
			 ) AS t(
			   id, page_index, file_key, filename, content_type,
			   ocr_raw_text, detected_student_no, detected_student_name,
			   matched_student_id, match_status, match_confidence, candidates_json, submission_id
			 )`,
			batch.ID, batch.SchoolID,
			ids, pageIndexes, fileKeys, filenames, contentTypes,
			ocrRawTexts, detectedNos, detectedNames,
			matchedStudentIDs, matchStatuses, matchConfidences, candidatesJSONs, submissionIDs,
		); err != nil {
			return apierror.Internal("Failed to insert paper scan pages")
		}
		return nil
	})
}

func (r *PaperScanWorksheetRepository) GetPaperScanBatch(ctx context.Context, batchID string) (*PaperScanBatchRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		b      PaperScanBatchRecord
		ca, ua time.Time
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, class_id, assignment_id, teacher_user_id,
		        status, total_pages, matched_count, archived_count, ocr_mode, created_at, updated_at
		 FROM paper_scan_batches
		 WHERE id = $1`,
		batchID,
	).Scan(
		&b.ID, &b.SchoolID, &b.ClassID, &b.AssignmentID, &b.TeacherUserID,
		&b.Status, &b.TotalPages, &b.MatchedCount, &b.ArchivedCount, &b.OCRMode, &ca, &ua,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("NOT_FOUND", "Paper scan batch not found")
	}
	if err != nil {
		return nil, apierror.Internal("Failed to load paper scan batch")
	}
	b.CreatedAt = FormatISO(ca)
	b.UpdatedAt = FormatISO(ua)
	return &b, nil
}

func (r *PaperScanWorksheetRepository) ListPaperScanBatchesByAssignment(ctx context.Context, assignmentID string, limit int) ([]PaperScanBatchRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, school_id, class_id, assignment_id, teacher_user_id,
		        status, total_pages, matched_count, archived_count, ocr_mode, created_at, updated_at
		 FROM paper_scan_batches
		 WHERE assignment_id = $1
		 ORDER BY created_at DESC
		 LIMIT $2`,
		assignmentID, limit,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to list paper scan batches")
	}
	defer rows.Close()

	out := make([]PaperScanBatchRecord, 0)
	for rows.Next() {
		var (
			b      PaperScanBatchRecord
			ca, ua time.Time
		)
		if err := rows.Scan(
			&b.ID, &b.SchoolID, &b.ClassID, &b.AssignmentID, &b.TeacherUserID,
			&b.Status, &b.TotalPages, &b.MatchedCount, &b.ArchivedCount, &b.OCRMode, &ca, &ua,
		); err != nil {
			continue
		}
		b.CreatedAt = FormatISO(ca)
		b.UpdatedAt = FormatISO(ua)
		out = append(out, b)
	}
	return out, rows.Err()
}

func (r *PaperScanWorksheetRepository) ListPaperScanPages(ctx context.Context, batchID string) ([]PaperScanPageRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT p.id, p.batch_id, p.school_id, p.page_index, p.file_key, p.filename, p.content_type,
		        p.ocr_raw_text, p.detected_student_no, p.detected_student_name,
		        p.matched_student_id, COALESCE(u.display_name, ''), COALESCE(rp.student_no, ''),
		        p.match_status, p.match_confidence, p.candidates_json, p.submission_id,
		        p.created_at, p.updated_at
		 FROM paper_scan_pages p
		 LEFT JOIN users u ON u.id = p.matched_student_id
		 LEFT JOIN role_profiles rp ON rp.user_id = p.matched_student_id
		 WHERE p.batch_id = $1
		 ORDER BY p.page_index ASC`,
		batchID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to list paper scan pages")
	}
	defer rows.Close()

	out := make([]PaperScanPageRecord, 0)
	for rows.Next() {
		var (
			p        PaperScanPageRecord
			candJSON string
			ca, ua   time.Time
		)
		if err := rows.Scan(
			&p.ID, &p.BatchID, &p.SchoolID, &p.PageIndex, &p.FileKey, &p.Filename, &p.ContentType,
			&p.OCRRawText, &p.DetectedStudentNo, &p.DetectedStudentName,
			&p.MatchedStudentID, &p.MatchedStudentName, &p.MatchedStudentNo,
			&p.MatchStatus, &p.MatchConfidence, &candJSON, &p.SubmissionID,
			&ca, &ua,
		); err != nil {
			continue
		}
		p.Candidates = make([]PaperScanCandidate, 0)
		_ = json.Unmarshal([]byte(candJSON), &p.Candidates)
		p.CreatedAt = FormatISO(ca)
		p.UpdatedAt = FormatISO(ua)
		out = append(out, p)
	}
	return out, rows.Err()
}

type PaperScanPageUpdate struct {
	PageID           string
	MatchedStudentID *string
	MatchStatus      string
}

type PaperScanOCRPageUpdate struct {
	PageID              string
	OCRRawText          string
	DetectedStudentNo   string
	DetectedStudentName string
	MatchedStudentID    *string
	MatchStatus         string
	MatchConfidence     float64
	Candidates          []PaperScanCandidate
}

func (r *PaperScanWorksheetRepository) UpdatePaperScanPages(ctx context.Context, batchID string, updates []PaperScanPageUpdate) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	// Deduplicate by pageID (last write wins) for deterministic UNNEST join updates.
	dedupIdx := make(map[string]int, len(updates))
	dedup := make([]PaperScanPageUpdate, 0, len(updates))
	for _, u := range updates {
		if idx, exists := dedupIdx[u.PageID]; exists {
			dedup[idx] = u
		} else {
			dedupIdx[u.PageID] = len(dedup)
			dedup = append(dedup, u)
		}
	}

	return WithTxInternal(ctx, r.pool, "Failed to start page update tx", "Failed to commit page updates", func(tx pgx.Tx) error {
		if len(dedup) > 0 {
			pageIDs := make([]string, len(dedup))
			matchedIDs := make([]*string, len(dedup))
			statuses := make([]string, len(dedup))
			for i, u := range dedup {
				pageIDs[i] = u.PageID
				matchedIDs[i] = u.MatchedStudentID
				statuses[i] = u.MatchStatus
			}
			if _, err := tx.Exec(
				ctx,
				`UPDATE paper_scan_pages AS p
				 SET matched_student_id = u.matched_student_id,
				     match_status = u.match_status,
				     updated_at = NOW()
				 FROM UNNEST($1::text[], $2::text[], $3::text[]) AS u(id, matched_student_id, match_status)
				 WHERE p.id = u.id AND p.batch_id = $4`,
				pageIDs, matchedIDs, statuses, batchID,
			); err != nil {
				return apierror.Internal("Failed to update paper scan pages")
			}
		}

		if _, err := tx.Exec(
			ctx,
			`UPDATE paper_scan_batches
			 SET matched_count = (
			       SELECT COUNT(*)::int
			       FROM paper_scan_pages
			       WHERE batch_id = $1
			         AND matched_student_id IS NOT NULL
			         AND match_status <> 'skipped'
			     ),
			     updated_at = NOW()
			 WHERE id = $1`,
			batchID,
		); err != nil {
			return apierror.Internal("Failed to update batch matched count")
		}
		return nil
	})
}

func bulkUpdatePaperScanPagesOCR(ctx context.Context, tx pgx.Tx, batchID string, updates []PaperScanOCRPageUpdate) error {
	if len(updates) == 0 {
		return nil
	}
	dedupIdx := make(map[string]int, len(updates))
	dedup := make([]PaperScanOCRPageUpdate, 0, len(updates))
	for _, u := range updates {
		if idx, exists := dedupIdx[u.PageID]; exists {
			dedup[idx] = u
		} else {
			dedupIdx[u.PageID] = len(dedup)
			dedup = append(dedup, u)
		}
	}

	pageIDs := make([]string, len(dedup))
	ocrTexts := make([]string, len(dedup))
	detectedNos := make([]string, len(dedup))
	detectedNames := make([]string, len(dedup))
	matchedIDs := make([]*string, len(dedup))
	statuses := make([]string, len(dedup))
	confidences := make([]float64, len(dedup))
	candidatesJSONs := make([]string, len(dedup))

	for i, u := range dedup {
		candBytes, _ := json.Marshal(u.Candidates)
		if len(candBytes) == 0 {
			candBytes = []byte("[]")
		}
		pageIDs[i] = u.PageID
		ocrTexts[i] = u.OCRRawText
		detectedNos[i] = u.DetectedStudentNo
		detectedNames[i] = u.DetectedStudentName
		matchedIDs[i] = u.MatchedStudentID
		statuses[i] = u.MatchStatus
		confidences[i] = u.MatchConfidence
		candidatesJSONs[i] = string(candBytes)
	}

	if _, err := tx.Exec(
		ctx,
		`UPDATE paper_scan_pages AS p
		 SET ocr_raw_text = u.ocr_raw_text,
		     detected_student_no = u.detected_student_no,
		     detected_student_name = u.detected_student_name,
		     matched_student_id = u.matched_student_id,
		     match_status = u.match_status,
		     match_confidence = u.match_confidence,
		     candidates_json = u.candidates_json,
		     updated_at = NOW()
		 FROM UNNEST(
		   $1::text[], $2::text[], $3::text[], $4::text[],
		   $5::text[], $6::text[], $7::double precision[], $8::text[]
		 ) AS u(
		   id, ocr_raw_text, detected_student_no, detected_student_name,
		   matched_student_id, match_status, match_confidence, candidates_json
		 )
		 WHERE p.id = u.id
		   AND p.batch_id = $9
		   AND p.match_status NOT IN ('manual_assigned', 'skipped')`,
		pageIDs, ocrTexts, detectedNos, detectedNames,
		matchedIDs, statuses, confidences, candidatesJSONs,
		batchID,
	); err != nil {
		return apierror.Internal("Failed to persist OCR page updates")
	}
	return nil
}

// ApplyPaperScanOCRPageUpdates flushes intermediate OCR progress in a single UNNEST batch
// and refreshes batch matched_count + updated_at heartbeat.
func (r *PaperScanWorksheetRepository) ApplyPaperScanOCRPageUpdates(
	ctx context.Context,
	batchID string,
	updates []PaperScanOCRPageUpdate,
) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	if len(updates) == 0 {
		return nil
	}
	return WithTxInternal(ctx, r.pool, "Failed to start OCR progress tx", "Failed to commit OCR progress", func(tx pgx.Tx) error {
		if err := bulkUpdatePaperScanPagesOCR(ctx, tx, batchID, updates); err != nil {
			return err
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE paper_scan_batches
			 SET matched_count = (
			       SELECT COUNT(*)::int
			       FROM paper_scan_pages
			       WHERE batch_id = $1
			         AND matched_student_id IS NOT NULL
			         AND match_status <> 'skipped'
			     ),
			     updated_at = NOW()
			 WHERE id = $1`,
			batchID,
		); err != nil {
			return apierror.Internal("Failed to refresh batch OCR progress")
		}
		return nil
	})
}

// FinalizePaperScanBatchOCR applies any remaining OCR updates via UNNEST, recalculates matched_count,
// and transitions a 'processing' batch to finalStatus (typically 'draft') with finalOCRMode.
func (r *PaperScanWorksheetRepository) FinalizePaperScanBatchOCR(
	ctx context.Context,
	batchID string,
	updates []PaperScanOCRPageUpdate,
	finalStatus string,
	finalOCRMode string,
) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	return WithTxInternal(ctx, r.pool, "Failed to start OCR finalize tx", "Failed to commit OCR finalize", func(tx pgx.Tx) error {
		if err := bulkUpdatePaperScanPagesOCR(ctx, tx, batchID, updates); err != nil {
			return err
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE paper_scan_batches
			 SET matched_count = (
			       SELECT COUNT(*)::int
			       FROM paper_scan_pages
			       WHERE batch_id = $1
			         AND matched_student_id IS NOT NULL
			         AND match_status <> 'skipped'
			     ),
			     status = CASE WHEN status = 'processing' THEN $2 ELSE status END,
			     ocr_mode = $3,
			     updated_at = NOW()
			 WHERE id = $1`,
			batchID, finalStatus, finalOCRMode,
		); err != nil {
			return apierror.Internal("Failed to finalize paper scan batch OCR")
		}
		return nil
	})
}

// RecoverStaleProcessingBatches transitions batches stuck in 'processing' older than staleBefore
// back to 'draft' with ocr_mode='fallback_manual' so they never remain permanently wedged.
func (r *PaperScanWorksheetRepository) RecoverStaleProcessingBatches(ctx context.Context, staleBefore time.Time) (int64, error) {
	if err := RequirePool(r.pool); err != nil {
		return 0, err
	}
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE paper_scan_batches
		 SET status = 'draft',
		     ocr_mode = 'fallback_manual',
		     updated_at = NOW()
		 WHERE status = 'processing'
		   AND updated_at < $1`,
		staleBefore.UTC(),
	)
	if err != nil {
		return 0, apierror.Internal("Failed to recover stale processing paper scan batches")
	}
	return tag.RowsAffected(), nil
}

type ArchivedPaperSubmission struct {
	SubmissionID string   `json:"submissionId"`
	StudentID    string   `json:"studentId"`
	PageIDs      []string `json:"pageIds"`
	FileKeys     []string `json:"fileKeys"`
	Created      bool     `json:"created"`
}

// PaperScanExistingSubmission describes an existing non-pending submission for a student
// on the target assignment so teachers can review overwrite conflicts before archiving.
type PaperScanExistingSubmission struct {
	SubmissionID     string   `json:"submissionId"`
	StudentID        string   `json:"studentId"`
	Status           string   `json:"status"`
	SubmissionSource string   `json:"submissionSource"`
	SubmittedAt      *string  `json:"submittedAt"`
	Score            *float64 `json:"score"`
}

// ListExistingAssignmentSubmissions returns all existing non-pending submissions for the given assignment,
// keyed by student_user_id, for pre-archive conflict detection.
func (r *PaperScanWorksheetRepository) ListExistingAssignmentSubmissions(
	ctx context.Context,
	assignmentID string,
) (map[string]PaperScanExistingSubmission, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, student_user_id, COALESCE(status, 'submitted'),
		        COALESCE(submission_source, 'online'), submitted_at, score
		 FROM submissions
		 WHERE assignment_id = $1
		   AND COALESCE(status, '') NOT IN ('', 'pending')`,
		assignmentID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to list existing assignment submissions")
	}
	defer rows.Close()

	out := make(map[string]PaperScanExistingSubmission)
	for rows.Next() {
		var (
			rec   PaperScanExistingSubmission
			subAt *time.Time
		)
		if err := rows.Scan(&rec.SubmissionID, &rec.StudentID, &rec.Status, &rec.SubmissionSource, &subAt, &rec.Score); err != nil {
			return nil, apierror.Internal("Failed to scan existing assignment submission")
		}
		rec.SubmittedAt = FormatISOPtr(subAt)
		out[rec.StudentID] = rec
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to finalize existing assignment submissions query")
	}
	return out, nil
}

func (r *PaperScanWorksheetRepository) ConfirmPaperScanBatchSubmissions(
	ctx context.Context,
	batchID string,
	assignmentID string,
	studentPages map[string][]PaperScanPageRecord,
	actorID ...string,
) ([]ArchivedPaperSubmission, error) {
	return r.ConfirmPaperScanBatchSubmissionsWithTxHook(ctx, batchID, assignmentID, studentPages, nil, actorID...)
}

// ConfirmPaperScanBatchSubmissionsWithTxHook archives matched student pages in a single transaction
// and optionally executes txHook inside the same transaction before commit (e.g., for AuditService.RecordTx).
func (r *PaperScanWorksheetRepository) ConfirmPaperScanBatchSubmissionsWithTxHook(
	ctx context.Context,
	batchID string,
	assignmentID string,
	studentPages map[string][]PaperScanPageRecord,
	txHook func(ctx context.Context, tx pgx.Tx) error,
	actorID ...string,
) ([]ArchivedPaperSubmission, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}

	var createdByPtr *string
	if len(actorID) > 0 && strings.TrimSpace(actorID[0]) != "" {
		uid := strings.TrimSpace(actorID[0])
		createdByPtr = &uid
	}

	studentIDs := make([]string, 0, len(studentPages))
	for sid, pages := range studentPages {
		if len(pages) > 0 {
			studentIDs = append(studentIDs, sid)
		}
	}
	slices.Sort(studentIDs)

	candidateSubIDs := make([]string, 0, len(studentIDs))
	contents := make([]string, 0, len(studentIDs))
	attachmentKeys := make([]string, 0, len(studentIDs))
	attachmentKeysJSONs := make([]string, 0, len(studentIDs))
	snapshotIDs := make([]string, 0, len(studentIDs))
	studentPageIDs := make(map[string][]string, len(studentIDs))
	studentFileKeys := make(map[string][]string, len(studentIDs))
	totalAssignedPages := 0

	for _, studentID := range studentIDs {
		pages := studentPages[studentID]
		firstKey := pages[0].FileKey
		pageIDs := make([]string, 0, len(pages))
		fileKeys := make([]string, 0, len(pages))
		contentLines := make([]string, 0, len(pages)+1)
		contentLines = append(contentLines, "【教师批量扫卷归档】纸质答卷已由任课教师扫描并归档，共 "+intToString(len(pages))+" 页。")
		for idx, pg := range pages {
			pageIDs = append(pageIDs, pg.ID)
			fileKeys = append(fileKeys, pg.FileKey)
			line := "第 " + intToString(idx+1) + " 页：" + pg.Filename + " (" + pg.FileKey + ")"
			if strings.TrimSpace(pg.OCRRawText) != "" {
				snippet := strings.TrimSpace(pg.OCRRawText)
				if len([]rune(snippet)) > 240 {
					snippet = string([]rune(snippet)[:240]) + "..."
				}
				line += "\n识别摘录：" + snippet
			}
			contentLines = append(contentLines, line)
		}
		keysRaw, _ := json.Marshal(fileKeys)
		candidateSubIDs = append(candidateSubIDs, auth.NewID("sub", 10))
		snapshotIDs = append(snapshotIDs, auth.NewID("sver", 10))
		contents = append(contents, strings.Join(contentLines, "\n"))
		attachmentKeys = append(attachmentKeys, firstKey)
		attachmentKeysJSONs = append(attachmentKeysJSONs, string(keysRaw))
		studentPageIDs[studentID] = pageIDs
		studentFileKeys[studentID] = fileKeys
		totalAssignedPages += len(pages)
	}

	archived := make([]ArchivedPaperSubmission, 0, len(studentIDs))
	err := WithTxInternal(ctx, r.pool, "Failed to begin archive tx", "Failed to commit archived submissions", func(tx pgx.Tx) error {
		now := time.Now().UTC()
		if len(studentIDs) > 0 {
			// Statement 1 (constant-SQL): archive immutable version snapshots for all existing non-pending
			// submissions that are about to be overwritten by this paper scan batch.
			if _, err := tx.Exec(
				ctx,
				`INSERT INTO submission_versions (
				   id, submission_id, assignment_id, student_user_id, version_number,
				   trigger_event, submission_status, content, attachment_key, attachment_keys_json,
				   answers_json, score, feedback, rubric_scores_json, question_scores_json,
				   grade_release_status, return_reason, revision_count,
				   submitted_at, graded_at, returned_at, created_by
				 )
				 SELECT
				   u.snapshot_id, s.id, s.assignment_id, s.student_user_id,
				   COALESCE((SELECT MAX(sv.version_number) FROM submission_versions sv WHERE sv.submission_id = s.id), 0) + 1,
				   'paper_scan_overwrite', COALESCE(s.status, 'submitted'), COALESCE(s.content, ''),
				   s.attachment_key,
				   CASE
				     WHEN s.attachment_keys_json IS NOT NULL AND BTRIM(s.attachment_keys_json) <> '' AND BTRIM(s.attachment_keys_json) <> '[]'
				       THEN s.attachment_keys_json
				     WHEN s.attachment_key IS NOT NULL AND BTRIM(s.attachment_key) <> ''
				       THEN jsonb_build_array(s.attachment_key)::text
				     ELSE '[]'
				   END,
				   COALESCE(s.answers_json, '[]'),
				   s.score, s.feedback, s.rubric_scores_json, s.question_scores_json,
				   COALESCE(s.grade_release_status, 'released'), s.return_reason, COALESCE(s.revision_count, 0),
				   s.submitted_at, s.graded_at, s.returned_at, $3::text
				 FROM UNNEST($2::text[], $4::text[]) AS u(student_user_id, snapshot_id)
				 JOIN submissions s
				   ON s.assignment_id = $1
				  AND s.student_user_id = u.student_user_id
				 WHERE COALESCE(s.status, '') NOT IN ('', 'pending')`,
				assignmentID, studentIDs, createdByPtr, snapshotIDs,
			); err != nil {
				return apierror.Internal("Failed to archive overwritten submission versions")
			}

			// Statement 2 (constant-SQL): bulk upsert submissions preserving all scanned pages in attachment_keys_json.
			rows, err := tx.Query(
				ctx,
				`INSERT INTO submissions (
				   id, assignment_id, student_user_id, content, attachment_key, attachment_keys_json,
				   status, submitted_at, submission_source, paper_scan_batch_id
				 )
				 SELECT
				   u.id, $1::text, u.student_user_id, u.content, u.attachment_key, u.attachment_keys_json,
				   'submitted', $2::timestamptz, 'paper_scan', $3::text
				 FROM UNNEST($4::text[], $5::text[], $6::text[], $7::text[], $8::text[])
				   AS u(id, student_user_id, content, attachment_key, attachment_keys_json)
				 ON CONFLICT (assignment_id, student_user_id) DO UPDATE SET
				   content = EXCLUDED.content,
				   attachment_key = EXCLUDED.attachment_key,
				   attachment_keys_json = EXCLUDED.attachment_keys_json,
				   annotated_attachment_key = NULL,
				   annotations_json = NULL,
				   status = CASE
				     WHEN submissions.status IS NULL OR submissions.status IN ('', 'pending', 'returned') THEN 'submitted'
				     ELSE submissions.status
				   END,
				   revision_count = COALESCE(submissions.revision_count, 0) + CASE
				     WHEN COALESCE(submissions.status, '') NOT IN ('', 'pending') THEN 1
				     ELSE 0
				   END,
				   submitted_at = COALESCE(submissions.submitted_at, EXCLUDED.submitted_at),
				   submission_source = 'paper_scan',
				   paper_scan_batch_id = EXCLUDED.paper_scan_batch_id
				 RETURNING student_user_id, id, (xmax = 0) AS created`,
				assignmentID, now, batchID,
				candidateSubIDs, studentIDs, contents, attachmentKeys, attachmentKeysJSONs,
			)
			if err != nil {
				return apierror.Internal("Failed to upsert paper scan submissions")
			}

			type subOutcome struct {
				subID   string
				created bool
			}
			outcomes := make(map[string]subOutcome, len(studentIDs))
			for rows.Next() {
				var stuID, subID string
				var created bool
				if err := rows.Scan(&stuID, &subID, &created); err != nil {
					rows.Close()
					return apierror.Internal("Failed to read upserted paper scan submission")
				}
				outcomes[stuID] = subOutcome{subID: subID, created: created}
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				return apierror.Internal("Failed to finalize paper scan submissions upsert")
			}

			allPageIDs := make([]string, 0, totalAssignedPages)
			allPageSubIDs := make([]string, 0, totalAssignedPages)
			for _, studentID := range studentIDs {
				out, ok := outcomes[studentID]
				if !ok {
					return apierror.Internal("Missing upserted paper scan submission")
				}
				pIDs := studentPageIDs[studentID]
				for _, pid := range pIDs {
					allPageIDs = append(allPageIDs, pid)
					allPageSubIDs = append(allPageSubIDs, out.subID)
				}
				archived = append(archived, ArchivedPaperSubmission{
					SubmissionID: out.subID,
					StudentID:    studentID,
					PageIDs:      pIDs,
					FileKeys:     studentFileKeys[studentID],
					Created:      out.created,
				})
			}

			if len(allPageIDs) > 0 {
				if _, err := tx.Exec(
					ctx,
					`UPDATE paper_scan_pages AS p
					 SET submission_id = u.submission_id,
					     updated_at = NOW()
					 FROM UNNEST($1::text[], $2::text[]) AS u(id, submission_id)
					 WHERE p.id = u.id AND p.batch_id = $3`,
					allPageIDs, allPageSubIDs, batchID,
				); err != nil {
					return apierror.Internal("Failed to link pages to submissions")
				}
			}
		}

		if _, err := tx.Exec(
			ctx,
			`UPDATE paper_scan_batches
			 SET status = 'archived',
			     archived_count = $1,
			     updated_at = NOW()
			 WHERE id = $2`,
			len(archived), batchID,
		); err != nil {
			return apierror.Internal("Failed to mark paper scan batch archived")
		}
		if txHook != nil {
			if err := txHook(ctx, tx); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return archived, nil
}

// ==================== Parent Child Link & Read-Only Mistakes ====================

func (r *PaperScanWorksheetRepository) IsParentLinkedToStudentInSchool(ctx context.Context, schoolID, parentID, studentID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var linked bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS (
			SELECT 1
			FROM parent_student_links psl
			JOIN users s ON s.id = psl.student_user_id
			WHERE psl.parent_user_id = $1
			  AND psl.student_user_id = $2
			  AND s.school_id = $3
			  AND s.role = 'student'
		)`,
		parentID, studentID, schoolID,
	).Scan(&linked)
	if err != nil {
		return false, apierror.Internal("Failed to verify parent-student link")
	}
	return linked, nil
}

func (r *PaperScanWorksheetRepository) GetStudentBasicInfo(ctx context.Context, schoolID, studentID string) (displayName string, studentNo string, err error) {
	if err := RequirePool(r.pool); err != nil {
		return "", "", err
	}
	err = r.pool.QueryRow(
		ctx,
		`SELECT u.display_name, COALESCE(rp.student_no, '')
		 FROM users u
		 LEFT JOIN role_profiles rp ON rp.user_id = u.id
		 WHERE u.id = $1 AND u.school_id = $2 AND u.role = 'student'`,
		studentID, schoolID,
	).Scan(&displayName, &studentNo)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", apierror.NotFound("NOT_FOUND", "Student not found")
	}
	if err != nil {
		return "", "", apierror.Internal("Failed to load student info")
	}
	return displayName, studentNo, nil
}

func (r *PaperScanWorksheetRepository) VerifyMistakeIDsOwnedByStudent(ctx context.Context, studentID string, mistakeIDs []string) ([]string, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if len(mistakeIDs) == 0 {
		return []string{}, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id FROM student_mistakes WHERE student_user_id = $1 AND id = ANY($2)`,
		studentID, mistakeIDs,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to verify mistake ownership")
	}
	defer rows.Close()
	out := make([]string, 0, len(mistakeIDs))
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			out = append(out, id)
		}
	}
	return out, rows.Err()
}

// ==================== Print Worksheet Batches ====================

type PrintWorksheetItemSnapshot struct {
	ID             string   `json:"id"`
	MistakeID      string   `json:"mistakeId,omitempty"`
	Subject        string   `json:"subject"`
	KnowledgePoint string   `json:"knowledgePoint"`
	QuestionText   string   `json:"questionText"`
	StudentAnswer  string   `json:"studentAnswer,omitempty"`
	CorrectAnswer  string   `json:"correctAnswer,omitempty"`
	ErrorReason    string   `json:"errorReason,omitempty"`
	ErrorReasons   []string `json:"errorReasons,omitempty"`
	Difficulty     string   `json:"difficulty,omitempty"`
	MasteryStatus  string   `json:"masteryStatus,omitempty"`
	StudentRatio   float64  `json:"studentRatio,omitempty"`
	MistakeCount   int      `json:"mistakeCount,omitempty"`
}

type PrintWorksheetBatchRecord struct {
	ID                 string                       `json:"id"`
	BatchCode          string                       `json:"batchCode"`
	SchoolID           string                       `json:"schoolId"`
	CreatorUserID      string                       `json:"creatorUserId"`
	CreatorRole        string                       `json:"creatorRole"`
	ScopeType          string                       `json:"scopeType"`
	ClassID            *string                      `json:"classId,omitempty"`
	StudentUserID      *string                      `json:"studentUserId,omitempty"`
	Title              string                       `json:"title"`
	IncludeAnswerSheet bool                         `json:"includeAnswerSheet"`
	BlankHeightMM      int                          `json:"blankHeightMm"`
	MistakeIDs         []string                     `json:"mistakeIds"`
	Items              []PrintWorksheetItemSnapshot `json:"items"`
	BackfillStatus     string                       `json:"backfillStatus"`
	BackfilledCount    int                          `json:"backfilledCount"`
	LastBackfilledAt   *string                      `json:"lastBackfilledAt,omitempty"`
	CreatedAt          string                       `json:"createdAt"`
	UpdatedAt          string                       `json:"updatedAt"`
}

func (r *PaperScanWorksheetRepository) CreatePrintWorksheetBatch(ctx context.Context, rec PrintWorksheetBatchRecord) (*PrintWorksheetBatchRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	idsBytes, _ := json.Marshal(rec.MistakeIDs)
	if len(idsBytes) == 0 {
		idsBytes = []byte("[]")
	}
	itemsBytes, _ := json.Marshal(rec.Items)
	if len(itemsBytes) == 0 {
		itemsBytes = []byte("[]")
	}
	var ca, ua time.Time
	err := r.pool.QueryRow(
		ctx,
		`INSERT INTO print_worksheet_batches (
		   id, batch_code, school_id, creator_user_id, creator_role, scope_type,
		   class_id, student_user_id, title, include_answer_sheet, blank_height_mm,
		   mistake_ids_json, items_snapshot_json, backfill_status, backfilled_count
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
		 RETURNING created_at, updated_at`,
		rec.ID, rec.BatchCode, rec.SchoolID, rec.CreatorUserID, rec.CreatorRole, rec.ScopeType,
		rec.ClassID, rec.StudentUserID, rec.Title, rec.IncludeAnswerSheet, rec.BlankHeightMM,
		string(idsBytes), string(itemsBytes), rec.BackfillStatus, rec.BackfilledCount,
	).Scan(&ca, &ua)
	if err != nil {
		return nil, apierror.Internal("Failed to create print worksheet batch")
	}
	rec.CreatedAt = FormatISO(ca)
	rec.UpdatedAt = FormatISO(ua)
	return &rec, nil
}

func scanPrintWorksheetBatch(row pgx.Row) (*PrintWorksheetBatchRecord, error) {
	var (
		rec            PrintWorksheetBatchRecord
		idsJSON        string
		itemsJSON      string
		lastBackfilled *time.Time
		ca, ua         time.Time
	)
	if err := row.Scan(
		&rec.ID, &rec.BatchCode, &rec.SchoolID, &rec.CreatorUserID, &rec.CreatorRole, &rec.ScopeType,
		&rec.ClassID, &rec.StudentUserID, &rec.Title, &rec.IncludeAnswerSheet, &rec.BlankHeightMM,
		&idsJSON, &itemsJSON, &rec.BackfillStatus, &rec.BackfilledCount, &lastBackfilled,
		&ca, &ua,
	); err != nil {
		return nil, err
	}
	rec.MistakeIDs = make([]string, 0)
	_ = json.Unmarshal([]byte(idsJSON), &rec.MistakeIDs)
	rec.Items = make([]PrintWorksheetItemSnapshot, 0)
	_ = json.Unmarshal([]byte(itemsJSON), &rec.Items)
	rec.LastBackfilledAt = FormatISOPtr(lastBackfilled)
	rec.CreatedAt = FormatISO(ca)
	rec.UpdatedAt = FormatISO(ua)
	return &rec, nil
}

func (r *PaperScanWorksheetRepository) GetPrintWorksheetBatch(ctx context.Context, batchIDOrCode string) (*PrintWorksheetBatchRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	row := r.pool.QueryRow(
		ctx,
		`SELECT id, batch_code, school_id, creator_user_id, creator_role, scope_type,
		        class_id, student_user_id, title, include_answer_sheet, blank_height_mm,
		        mistake_ids_json, items_snapshot_json, backfill_status, backfilled_count, last_backfilled_at,
		        created_at, updated_at
		 FROM print_worksheet_batches
		 WHERE id = $1 OR batch_code = $1
		 LIMIT 1`,
		batchIDOrCode,
	)
	rec, err := scanPrintWorksheetBatch(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apierror.NotFound("NOT_FOUND", "Print worksheet batch not found")
	}
	if err != nil {
		return nil, apierror.Internal("Failed to load print worksheet batch")
	}
	return rec, nil
}

func (r *PaperScanWorksheetRepository) ListPrintWorksheetBatchesForStudent(ctx context.Context, schoolID, studentID string, limit int) ([]PrintWorksheetBatchRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, batch_code, school_id, creator_user_id, creator_role, scope_type,
		        class_id, student_user_id, title, include_answer_sheet, blank_height_mm,
		        mistake_ids_json, items_snapshot_json, backfill_status, backfilled_count, last_backfilled_at,
		        created_at, updated_at
		 FROM print_worksheet_batches
		 WHERE school_id = $1 AND student_user_id = $2
		 ORDER BY created_at DESC
		 LIMIT $3`,
		schoolID, studentID, limit,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to list student print worksheet batches")
	}
	defer rows.Close()
	out := make([]PrintWorksheetBatchRecord, 0)
	for rows.Next() {
		rec, err := scanPrintWorksheetBatch(rows)
		if err != nil {
			continue
		}
		out = append(out, *rec)
	}
	return out, rows.Err()
}

func (r *PaperScanWorksheetRepository) ListPrintWorksheetBatchesForTeacher(ctx context.Context, schoolID, teacherID, classID string, isAdmin bool, limit int) ([]PrintWorksheetBatchRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	var (
		rows pgx.Rows
		err  error
	)
	if strings.TrimSpace(classID) != "" {
		rows, err = r.pool.Query(
			ctx,
			`SELECT id, batch_code, school_id, creator_user_id, creator_role, scope_type,
			        class_id, student_user_id, title, include_answer_sheet, blank_height_mm,
			        mistake_ids_json, items_snapshot_json, backfill_status, backfilled_count, last_backfilled_at,
			        created_at, updated_at
			 FROM print_worksheet_batches
			 WHERE school_id = $1 AND class_id = $2
			 ORDER BY created_at DESC
			 LIMIT $3`,
			schoolID, classID, limit,
		)
	} else if isAdmin {
		rows, err = r.pool.Query(
			ctx,
			`SELECT id, batch_code, school_id, creator_user_id, creator_role, scope_type,
			        class_id, student_user_id, title, include_answer_sheet, blank_height_mm,
			        mistake_ids_json, items_snapshot_json, backfill_status, backfilled_count, last_backfilled_at,
			        created_at, updated_at
			 FROM print_worksheet_batches
			 WHERE school_id = $1 AND creator_role IN ('teacher', 'admin')
			 ORDER BY created_at DESC
			 LIMIT $2`,
			schoolID, limit,
		)
	} else {
		rows, err = r.pool.Query(
			ctx,
			`SELECT id, batch_code, school_id, creator_user_id, creator_role, scope_type,
			        class_id, student_user_id, title, include_answer_sheet, blank_height_mm,
			        mistake_ids_json, items_snapshot_json, backfill_status, backfilled_count, last_backfilled_at,
			        created_at, updated_at
			 FROM print_worksheet_batches
			 WHERE school_id = $1 AND creator_user_id = $2
			 ORDER BY created_at DESC
			 LIMIT $3`,
			schoolID, teacherID, limit,
		)
	}
	if err != nil {
		return nil, apierror.Internal("Failed to list teacher print worksheet batches")
	}
	defer rows.Close()
	out := make([]PrintWorksheetBatchRecord, 0)
	for rows.Next() {
		rec, err := scanPrintWorksheetBatch(rows)
		if err != nil {
			continue
		}
		out = append(out, *rec)
	}
	return out, rows.Err()
}

type printWorksheetRowQuerier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func updatePrintWorksheetBackfillStateWithQuerier(
	ctx context.Context,
	q printWorksheetRowQuerier,
	batchID string,
	status string,
	backfilledCount int,
) (*PrintWorksheetBatchRecord, error) {
	row := q.QueryRow(
		ctx,
		`UPDATE print_worksheet_batches
		 SET backfill_status = $1,
		     backfilled_count = $2,
		     last_backfilled_at = NOW(),
		     updated_at = NOW()
		 WHERE id = $3
		 RETURNING id, batch_code, school_id, creator_user_id, creator_role, scope_type,
		           class_id, student_user_id, title, include_answer_sheet, blank_height_mm,
		           mistake_ids_json, items_snapshot_json, backfill_status, backfilled_count, last_backfilled_at,
		           created_at, updated_at`,
		status, backfilledCount, batchID,
	)
	rec, err := scanPrintWorksheetBatch(row)
	if err != nil {
		return nil, apierror.Internal("Failed to update print worksheet backfill state")
	}
	return rec, nil
}

func (r *PaperScanWorksheetRepository) UpdatePrintWorksheetBackfillState(
	ctx context.Context,
	batchID string,
	status string,
	backfilledCount int,
) (*PrintWorksheetBatchRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	return updatePrintWorksheetBackfillStateWithQuerier(ctx, r.pool, batchID, status, backfilledCount)
}

func (r *PaperScanWorksheetRepository) UpdatePrintWorksheetBackfillStateTx(
	ctx context.Context,
	tx pgx.Tx,
	batchID string,
	status string,
	backfilledCount int,
) (*PrintWorksheetBatchRecord, error) {
	if tx == nil {
		return nil, apierror.Internal("Transaction is required to update print worksheet backfill state")
	}
	return updatePrintWorksheetBackfillStateWithQuerier(ctx, tx, batchID, status, backfilledCount)
}

func intToString(n int) string {
	if n == 0 {
		return "0"
	}
	neg := false
	if n < 0 {
		neg = true
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
