package repository

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// StorageAuthRepository queries DB metadata tables for fine-grained attachment download authorization.
type StorageAuthRepository struct {
	pool *pgxpool.Pool
}

func NewStorageAuthRepository(pool *pgxpool.Pool) *StorageAuthRepository {
	return &StorageAuthRepository{pool: pool}
}

type LeaveAttachmentRecord struct {
	ParentID string
	ClassID  string
}

type MessageAttachmentRecord struct {
	SchoolID        string
	SenderUserID    string
	RecipientUserID string
	RecalledAt      *time.Time
}

type TextbookDocumentAuthRecord struct {
	SchoolID       string
	UploaderUserID string
	ClassID        *string
	SourceType     string
}

type HomeworkSubmissionAuthRecord struct {
	SchoolID                   string
	ClassID                    string
	AssignmentID               string
	StudentUserID              string
	TeacherUserID              string
	GradeReleaseStatus         string
	MatchedVoiceFeedback       bool
	MatchedAnnotatedAttachment bool
}

type AssignmentAttachmentAuthRecord struct {
	SchoolID             string
	ClassID              string
	TeacherUserID        string
	Status               string
	TargetStudentIDsJSON string
}

type AttachmentEntityType string

const (
	AttachmentEntityAssignment       AttachmentEntityType = "assignment"
	AttachmentEntitySubmission       AttachmentEntityType = "submission"
	AttachmentEntityLeaveRequest     AttachmentEntityType = "leave_request"
	AttachmentEntityMessage          AttachmentEntityType = "message"
	AttachmentEntityAnnouncement     AttachmentEntityType = "announcement"
	AttachmentEntityTextbookDocument AttachmentEntityType = "textbook_document"
	AttachmentEntityLessonPlan       AttachmentEntityType = "lesson_plan"
	AttachmentEntityPaperScanPage    AttachmentEntityType = "paper_scan_page"
)

type AttachmentBinding struct {
	EntityType  AttachmentEntityType
	EntityID    string
	OwnerUserID string
	SchoolID    string
}

type LessonPlanAttachmentAuthRecord struct {
	ID            string
	SchoolID      string
	ClassID       *string
	TeacherUserID string
}

type AnnouncementAttachmentAuthRecord struct {
	SchoolID     string
	ClassID      *string
	AuthorUserID string
	Audience     string
}

func (r *StorageAuthRepository) FindLeaveByAttachmentKey(ctx context.Context, key string) (*LeaveAttachmentRecord, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	var rec LeaveAttachmentRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT parent_id, class_id
		 FROM leave_requests
		 WHERE attachment_key = $1
		 ORDER BY created_at ASC, id ASC
		 LIMIT 1`,
		key,
	).Scan(&rec.ParentID, &rec.ClassID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (r *StorageAuthRepository) FindMessageByAttachmentKey(ctx context.Context, key string) (*MessageAttachmentRecord, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	var rec MessageAttachmentRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT school_id, sender_user_id, recipient_user_id, recalled_at
		 FROM home_school_messages
		 WHERE attachment_key = $1
		 ORDER BY created_at ASC, id ASC
		 LIMIT 1`,
		key,
	).Scan(&rec.SchoolID, &rec.SenderUserID, &rec.RecipientUserID, &rec.RecalledAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (r *StorageAuthRepository) FindTextbookDocumentByKey(ctx context.Context, key string) (*TextbookDocumentAuthRecord, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	var rec TextbookDocumentAuthRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT school_id, uploader_user_id, class_id, source_type
		 FROM textbook_documents
		 WHERE r2_key = $1 AND deleted_at IS NULL
		 ORDER BY created_at ASC, id ASC
		 LIMIT 1`,
		key,
	).Scan(&rec.SchoolID, &rec.UploaderUserID, &rec.ClassID, &rec.SourceType)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (r *StorageAuthRepository) FindHomeworkSubmissionByAttachmentKey(ctx context.Context, key string) (*HomeworkSubmissionAuthRecord, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	var rec HomeworkSubmissionAuthRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT sc.school_id, a.class_id, sub.assignment_id, sub.student_user_id, a.teacher_user_id,
		        COALESCE(sub.grade_release_status, 'released'),
		        COALESCE(sub.voice_feedback_key = $1, FALSE),
		        COALESCE(sub.annotated_attachment_key = $1, FALSE)
		 FROM submissions sub
		 JOIN assignments a ON a.id = sub.assignment_id
		 JOIN subjects_courses sc ON sc.id = a.course_id
		 WHERE (
		   sub.attachment_key = $1
		   OR sub.voice_feedback_key = $1
		   OR sub.annotated_attachment_key = $1
		   OR (
		     sub.attachment_keys_json LIKE '%' || $1 || '%'
		     AND EXISTS (
		       SELECT 1
		       FROM jsonb_array_elements_text(
		         CASE WHEN sub.attachment_keys_json ~ '^\s*\[' THEN sub.attachment_keys_json::jsonb ELSE '[]'::jsonb END
		       ) AS elem(val)
		       WHERE elem.val = $1
		     )
		   )
		 ) AND a.deleted_at IS NULL
		 ORDER BY sub.submitted_at ASC NULLS LAST, sub.id ASC
		 LIMIT 1`,
		key,
	).Scan(
		&rec.SchoolID,
		&rec.ClassID,
		&rec.AssignmentID,
		&rec.StudentUserID,
		&rec.TeacherUserID,
		&rec.GradeReleaseStatus,
		&rec.MatchedVoiceFeedback,
		&rec.MatchedAnnotatedAttachment,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (r *StorageAuthRepository) FindAssignmentByAttachmentKey(ctx context.Context, key string) (*AssignmentAttachmentAuthRecord, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	var rec AssignmentAttachmentAuthRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT sc.school_id, a.class_id, a.teacher_user_id, a.status, COALESCE(a.target_student_ids_json, '[]')
		 FROM assignments a
		 JOIN subjects_courses sc ON sc.id = a.course_id
		 WHERE a.attachment_key = $1 AND a.deleted_at IS NULL
		 ORDER BY a.created_at ASC, a.id ASC
		 LIMIT 1`,
		key,
	).Scan(&rec.SchoolID, &rec.ClassID, &rec.TeacherUserID, &rec.Status, &rec.TargetStudentIDsJSON)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (r *StorageAuthRepository) FindAssignmentsByAttachmentKey(ctx context.Context, key string) ([]AssignmentAttachmentAuthRecord, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT sc.school_id, a.class_id, a.teacher_user_id, a.status, COALESCE(a.target_student_ids_json, '[]')
		 FROM assignments a
		 JOIN subjects_courses sc ON sc.id = a.course_id
		 WHERE a.attachment_key = $1 AND a.deleted_at IS NULL
		 ORDER BY a.created_at ASC, a.id ASC`,
		key,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]AssignmentAttachmentAuthRecord, 0)
	for rows.Next() {
		var rec AssignmentAttachmentAuthRecord
		if err := rows.Scan(&rec.SchoolID, &rec.ClassID, &rec.TeacherUserID, &rec.Status, &rec.TargetStudentIDsJSON); err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func (r *StorageAuthRepository) FindLessonPlanByAttachmentKey(ctx context.Context, key string) (*LessonPlanAttachmentAuthRecord, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	var rec LessonPlanAttachmentAuthRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, class_id, teacher_user_id
		 FROM lesson_plans
		 WHERE deleted_at IS NULL
		   AND attachment_keys_json LIKE '%' || $1 || '%'
		   AND EXISTS (
		     SELECT 1
		     FROM jsonb_array_elements_text(
		       CASE WHEN attachment_keys_json ~ '^\s*\[' THEN attachment_keys_json::jsonb ELSE '[]'::jsonb END
		     ) AS elem(val)
		     WHERE elem.val = $1
		   )
		 ORDER BY created_at ASC, id ASC
		 LIMIT 1`,
		key,
	).Scan(&rec.ID, &rec.SchoolID, &rec.ClassID, &rec.TeacherUserID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func buildIsSubstituteTeacherForLessonPlanTodaySQL() string {
	return `SELECT EXISTS(
			SELECT 1
			FROM timetable_date_overrides tdo
			JOIN lesson_plans lp
			  ON lp.id = tdo.lesson_plan_id
			 AND lp.school_id = tdo.school_id
			 AND lp.deleted_at IS NULL
			LEFT JOIN class_timetable_slots bs
			  ON tdo.base_slot_id IS NOT NULL
			 AND BTRIM(tdo.base_slot_id) <> ''
			 AND bs.id = tdo.base_slot_id
			 AND bs.school_id = tdo.school_id
			 AND bs.class_id = tdo.class_id
			LEFT JOIN users creator
			  ON creator.id = tdo.created_by
			 AND creator.school_id = tdo.school_id
			WHERE tdo.school_id = $1
			  AND tdo.teacher_user_id = $2
			  AND tdo.override_type = 'substitute'
			  AND tdo.lesson_plan_id = $3
			  AND tdo.override_date = ` + SchoolTodayDateSQL("$1") + `
			  AND BTRIM(COALESCE(tdo.created_by, '')) <> ''
			  AND BTRIM(COALESCE(lp.teacher_user_id, '')) <> ''
			  AND (lp.class_id IS NULL OR BTRIM(lp.class_id) = '' OR lp.class_id = tdo.class_id)
			  AND (
			    lp.teacher_user_id = tdo.created_by
			    OR (
			      creator.role = 'admin'
			      AND (
			        lp.class_id = tdo.class_id
			        OR (bs.teacher_user_id IS NOT NULL AND BTRIM(bs.teacher_user_id) <> '' AND lp.teacher_user_id = bs.teacher_user_id)
			      )
			    )
			  )
		)`
}

// IsSubstituteTeacherForLessonPlanToday 判定教师在当日（或尚未过期的代课交接中）是否被指派为关联该教案的代课教师。
func (r *StorageAuthRepository) IsSubstituteTeacherForLessonPlanToday(ctx context.Context, schoolID, teacherID, lessonPlanID string) (bool, error) {
	if r == nil || r.pool == nil || schoolID == "" || teacherID == "" || lessonPlanID == "" {
		return false, nil
	}
	var allowed bool
	err := r.pool.QueryRow(
		ctx,
		buildIsSubstituteTeacherForLessonPlanTodaySQL(),
		schoolID, teacherID, lessonPlanID,
	).Scan(&allowed)
	if err != nil {
		return false, err
	}
	return allowed, nil
}

func (r *StorageAuthRepository) FindAnnouncementByAttachmentKey(ctx context.Context, key string) (*AnnouncementAttachmentAuthRecord, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	var rec AnnouncementAttachmentAuthRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT school_id, class_id, author_user_id, audience
		 FROM announcements
		 WHERE attachment_key = $1 AND deleted_at IS NULL
		 ORDER BY created_at ASC, id ASC
		 LIMIT 1`,
		key,
	).Scan(&rec.SchoolID, &rec.ClassID, &rec.AuthorUserID, &rec.Audience)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (r *StorageAuthRepository) FindAttachmentBindingsByKey(ctx context.Context, key string) ([]AttachmentBinding, error) {
	if r == nil || r.pool == nil || key == "" {
		return nil, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT entity_type, entity_id, owner_user_id, school_id FROM (
		   SELECT 'assignment' AS entity_type, a.id AS entity_id, a.teacher_user_id AS owner_user_id, sc.school_id, a.created_at AS sort_ts
		   FROM assignments a
		   JOIN subjects_courses sc ON sc.id = a.course_id
		   WHERE a.attachment_key = $1
		   UNION ALL
		   SELECT 'submission' AS entity_type, sub.id AS entity_id, sub.student_user_id AS owner_user_id, sc.school_id, sub.submitted_at AS sort_ts
		   FROM submissions sub
		   JOIN assignments a ON a.id = sub.assignment_id
		   JOIN subjects_courses sc ON sc.id = a.course_id
		   WHERE sub.attachment_key = $1
		      OR (
		        sub.attachment_keys_json LIKE '%' || $1 || '%'
		        AND EXISTS (
		          SELECT 1
		          FROM jsonb_array_elements_text(
		            CASE WHEN sub.attachment_keys_json ~ '^\s*\[' THEN sub.attachment_keys_json::jsonb ELSE '[]'::jsonb END
		          ) AS elem(val)
		          WHERE elem.val = $1
		        )
		      )
		   UNION ALL
		   SELECT 'submission' AS entity_type, sub.id AS entity_id, a.teacher_user_id AS owner_user_id, sc.school_id, sub.graded_at AS sort_ts
		   FROM submissions sub
		   JOIN assignments a ON a.id = sub.assignment_id
		   JOIN subjects_courses sc ON sc.id = a.course_id
		   WHERE sub.voice_feedback_key = $1 OR sub.annotated_attachment_key = $1
		   UNION ALL
		   SELECT 'submission' AS entity_type, sv.submission_id AS entity_id, sv.student_user_id AS owner_user_id, sc.school_id, sv.created_at AS sort_ts
		   FROM submission_versions sv
		   JOIN assignments a ON a.id = sv.assignment_id
		   JOIN subjects_courses sc ON sc.id = a.course_id
		   WHERE sv.attachment_key = $1
		      OR (
		        sv.attachment_keys_json LIKE '%' || $1 || '%'
		        AND EXISTS (
		          SELECT 1
		          FROM jsonb_array_elements_text(
		            CASE WHEN sv.attachment_keys_json ~ '^\s*\[' THEN sv.attachment_keys_json::jsonb ELSE '[]'::jsonb END
		          ) AS elem(val)
		          WHERE elem.val = $1
		        )
		      )
		   UNION ALL
		   SELECT 'leave_request' AS entity_type, lr.id AS entity_id, lr.parent_id AS owner_user_id, lr.school_id, lr.created_at AS sort_ts
		   FROM leave_requests lr
		   WHERE lr.attachment_key = $1
		   UNION ALL
		   SELECT 'message' AS entity_type, m.id AS entity_id, m.sender_user_id AS owner_user_id, m.school_id, m.created_at AS sort_ts
		   FROM home_school_messages m
		   WHERE m.attachment_key = $1
		   UNION ALL
		   SELECT 'announcement' AS entity_type, an.id AS entity_id, an.author_user_id AS owner_user_id, an.school_id, an.created_at AS sort_ts
		   FROM announcements an
		   WHERE an.attachment_key = $1
		   UNION ALL
		   SELECT 'textbook_document' AS entity_type, td.id AS entity_id, td.uploader_user_id AS owner_user_id, td.school_id, td.created_at AS sort_ts
		   FROM textbook_documents td
		   WHERE td.r2_key = $1
		   UNION ALL
		   SELECT 'lesson_plan' AS entity_type, lp.id AS entity_id, lp.teacher_user_id AS owner_user_id, lp.school_id, lp.created_at AS sort_ts
		   FROM lesson_plans lp
		   WHERE lp.attachment_keys_json LIKE '%' || $1 || '%'
		     AND EXISTS (
		       SELECT 1
		       FROM jsonb_array_elements_text(
		         CASE WHEN lp.attachment_keys_json ~ '^\s*\[' THEN lp.attachment_keys_json::jsonb ELSE '[]'::jsonb END
		       ) AS elem(val)
		       WHERE elem.val = $1
		     )
		   UNION ALL
		   SELECT 'paper_scan_page' AS entity_type, psp.id AS entity_id, psb.teacher_user_id AS owner_user_id, psb.school_id, psp.created_at AS sort_ts
		   FROM paper_scan_pages psp
		   JOIN paper_scan_batches psb ON psb.id = psp.batch_id
		   WHERE psp.file_key = $1
		 ) AS bindings
		 ORDER BY sort_ts ASC NULLS LAST, entity_type ASC, entity_id ASC`,
		key,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]AttachmentBinding, 0)
	for rows.Next() {
		var entityType string
		var b AttachmentBinding
		if err := rows.Scan(&entityType, &b.EntityID, &b.OwnerUserID, &b.SchoolID); err != nil {
			return nil, err
		}
		b.EntityType = AttachmentEntityType(entityType)
		out = append(out, b)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func (r *StorageAuthRepository) ListParentLinkedStudentsInClass(ctx context.Context, parentUserID, classID string) ([]string, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT psl.student_user_id
		 FROM parent_student_links psl
		 JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
		 WHERE psl.parent_user_id = $1 AND ce.class_id = $2
		 ORDER BY psl.student_user_id ASC`,
		parentUserID, classID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]string, 0)
	for rows.Next() {
		var sid string
		if err := rows.Scan(&sid); err != nil {
			return nil, err
		}
		out = append(out, sid)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func (r *StorageAuthRepository) IsParentOfStudent(ctx context.Context, parentUserID, studentUserID string) (bool, error) {
	if r == nil || r.pool == nil {
		return false, nil
	}
	var id string
	err := r.pool.QueryRow(
		ctx,
		`SELECT id
		 FROM parent_student_links
		 WHERE parent_user_id = $1 AND student_user_id = $2
		 LIMIT 1`,
		parentUserID, studentUserID,
	).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (r *StorageAuthRepository) IsClassInSchool(ctx context.Context, classID, schoolID string) (bool, error) {
	if r == nil || r.pool == nil {
		return false, nil
	}
	var id string
	err := r.pool.QueryRow(
		ctx,
		`SELECT id
		 FROM grades_classes
		 WHERE id = $1 AND school_id = $2
		 LIMIT 1`,
		classID, schoolID,
	).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}
