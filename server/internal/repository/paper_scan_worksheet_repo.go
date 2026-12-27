package repository

import (
	"context"
	"encoding/json"
	"errors"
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

		for _, p := range pages {
			candBytes, _ := json.Marshal(p.Candidates)
			if len(candBytes) == 0 {
				candBytes = []byte("[]")
			}
			if _, err := tx.Exec(
				ctx,
				`INSERT INTO paper_scan_pages (
				   id, batch_id, school_id, page_index, file_key, filename, content_type,
				   ocr_raw_text, detected_student_no, detected_student_name,
				   matched_student_id, match_status, match_confidence, candidates_json, submission_id
				 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
				p.ID, batch.ID, batch.SchoolID, p.PageIndex, p.FileKey, p.Filename, p.ContentType,
				p.OCRRawText, p.DetectedStudentNo, p.DetectedStudentName,
				p.MatchedStudentID, p.MatchStatus, p.MatchConfidence, string(candBytes), p.SubmissionID,
			); err != nil {
				return apierror.Internal("Failed to insert paper scan page")
			}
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

func (r *PaperScanWorksheetRepository) UpdatePaperScanPages(ctx context.Context, batchID string, updates []PaperScanPageUpdate) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	return WithTxInternal(ctx, r.pool, "Failed to start page update tx", "Failed to commit page updates", func(tx pgx.Tx) error {
		for _, u := range updates {
			if _, err := tx.Exec(
				ctx,
				`UPDATE paper_scan_pages
				 SET matched_student_id = $1,
				     match_status = $2,
				     updated_at = NOW()
				 WHERE id = $3 AND batch_id = $4`,
				u.MatchedStudentID, u.MatchStatus, u.PageID, batchID,
			); err != nil {
				return apierror.Internal("Failed to update paper scan page")
			}
		}

		var matchedCount int
		if err := tx.QueryRow(
			ctx,
			`SELECT COUNT(*)::int
			 FROM paper_scan_pages
			 WHERE batch_id = $1
			   AND matched_student_id IS NOT NULL
			   AND match_status <> 'skipped'`,
			batchID,
		).Scan(&matchedCount); err != nil {
			return apierror.Internal("Failed to recount matched pages")
		}

		if _, err := tx.Exec(
			ctx,
			`UPDATE paper_scan_batches
			 SET matched_count = $1, updated_at = NOW()
			 WHERE id = $2`,
			matchedCount, batchID,
		); err != nil {
			return apierror.Internal("Failed to update batch matched count")
		}
		return nil
	})
}

type ArchivedPaperSubmission struct {
	SubmissionID string   `json:"submissionId"`
	StudentID    string   `json:"studentId"`
	PageIDs      []string `json:"pageIds"`
	FileKeys     []string `json:"fileKeys"`
	Created      bool     `json:"created"`
}

func (r *PaperScanWorksheetRepository) ConfirmPaperScanBatchSubmissions(
	ctx context.Context,
	batchID string,
	assignmentID string,
	studentPages map[string][]PaperScanPageRecord,
) ([]ArchivedPaperSubmission, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	archived := make([]ArchivedPaperSubmission, 0, len(studentPages))
	err := WithTxInternal(ctx, r.pool, "Failed to begin archive tx", "Failed to commit archived submissions", func(tx pgx.Tx) error {
		now := time.Now().UTC()
		for studentID, pages := range studentPages {
			if len(pages) == 0 {
				continue
			}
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
			content := strings.Join(contentLines, "\n")

			var existingID string
			var existingStatus string
			err := tx.QueryRow(
				ctx,
				`SELECT id, status FROM submissions WHERE assignment_id = $1 AND student_user_id = $2 LIMIT 1`,
				assignmentID, studentID,
			).Scan(&existingID, &existingStatus)

			var subID string
			created := false
			if errors.Is(err, pgx.ErrNoRows) {
				subID = auth.NewID("sub", 10)
				created = true
				if _, err := tx.Exec(
					ctx,
					`INSERT INTO submissions (
					   id, assignment_id, student_user_id, content, attachment_key,
					   status, submitted_at, submission_source, paper_scan_batch_id
					 ) VALUES ($1, $2, $3, $4, $5, 'submitted', $6, 'paper_scan', $7)`,
					subID, assignmentID, studentID, content, firstKey, now, batchID,
				); err != nil {
					return apierror.Internal("Failed to create paper scan submission")
				}
			} else if err != nil {
				return apierror.Internal("Failed to query existing submission")
			} else {
				subID = existingID
				nextStatus := existingStatus
				if nextStatus == "" || nextStatus == "pending" || nextStatus == "returned" {
					nextStatus = "submitted"
				}
				if _, err := tx.Exec(
					ctx,
					`UPDATE submissions
					 SET content = $1,
					     attachment_key = $2,
					     status = $3,
					     submitted_at = COALESCE(submitted_at, $4),
					     submission_source = 'paper_scan',
					     paper_scan_batch_id = $5
					 WHERE id = $6`,
					content, firstKey, nextStatus, now, batchID, subID,
				); err != nil {
					return apierror.Internal("Failed to update paper scan submission")
				}
			}

			for _, pg := range pages {
				if _, err := tx.Exec(
					ctx,
					`UPDATE paper_scan_pages
					 SET submission_id = $1, updated_at = NOW()
					 WHERE id = $2 AND batch_id = $3`,
					subID, pg.ID, batchID,
				); err != nil {
					return apierror.Internal("Failed to link page to submission")
				}
			}

			archived = append(archived, ArchivedPaperSubmission{
				SubmissionID: subID,
				StudentID:    studentID,
				PageIDs:      pageIDs,
				FileKeys:     fileKeys,
				Created:      created,
			})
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
		rec             PrintWorksheetBatchRecord
		idsJSON         string
		itemsJSON       string
		lastBackfilled  *time.Time
		ca, ua          time.Time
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

func (r *PaperScanWorksheetRepository) UpdatePrintWorksheetBackfillState(
	ctx context.Context,
	batchID string,
	status string,
	backfilledCount int,
) (*PrintWorksheetBatchRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	row := r.pool.QueryRow(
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
