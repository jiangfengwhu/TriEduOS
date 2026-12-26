package repository

import (
	"context"
	"errors"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

const (
	RecycleEntityAssignment       = "assignment"
	RecycleEntityLessonPlan       = "lesson_plan"
	RecycleEntityAnnouncement     = "announcement"
	RecycleEntityTextbookDocument = "textbook_document"

	DefaultRecycleBinRetentionDays = 30
)

func IsValidRecycleEntityType(entityType string) bool {
	switch entityType {
	case RecycleEntityAssignment, RecycleEntityLessonPlan, RecycleEntityAnnouncement, RecycleEntityTextbookDocument:
		return true
	default:
		return false
	}
}

type RecycleBinItem struct {
	ID              string         `json:"id"`
	EntityType      string         `json:"entityType"`
	TitleZh         string         `json:"titleZh"`
	TitleEn         string         `json:"titleEn"`
	Subtitle        string         `json:"subtitle,omitempty"`
	ClassID         *string        `json:"classId,omitempty"`
	ClassName       *string        `json:"className,omitempty"`
	ClassNameEn     *string        `json:"classNameEn,omitempty"`
	DeletedAt       string         `json:"deletedAt"`
	DeletedBy       *string        `json:"deletedBy,omitempty"`
	DeletedByName   *string        `json:"deletedByName,omitempty"`
	DeletedByNameEn *string        `json:"deletedByNameEn,omitempty"`
	ExpiresAt       string         `json:"expiresAt"`
	RemainingDays   int            `json:"remainingDays"`
	Meta            map[string]any `json:"meta,omitempty"`

	deletedAtTime time.Time
}

type RecycleBinCounts struct {
	All              int `json:"all"`
	Assignment       int `json:"assignment"`
	LessonPlan       int `json:"lesson_plan"`
	Announcement     int `json:"announcement"`
	TextbookDocument int `json:"textbook_document"`
}

type RecycleBinListResult struct {
	Items         []RecycleBinItem `json:"items"`
	Counts        RecycleBinCounts `json:"counts"`
	RetentionDays int              `json:"retentionDays"`
}

type RecycleBinRecordMeta struct {
	ID          string
	EntityType  string
	SchoolID    string
	ClassID     *string
	OwnerUserID string
	TitleZh     string
	TitleEn     string
	R2Key       string
	DeletedAt   time.Time
	DeletedBy   *string
}

type PurgeExpiredResult struct {
	Assignments       int64 `json:"assignments"`
	LessonPlans       int64 `json:"lessonPlans"`
	Announcements     int64 `json:"announcements"`
	TextbookDocuments int64 `json:"textbookDocuments"`
	Total             int64 `json:"total"`
}

type RecycleBinRepository struct {
	pool *pgxpool.Pool
}

func NewRecycleBinRepository(pool *pgxpool.Pool) *RecycleBinRepository {
	return &RecycleBinRepository{pool: pool}
}

func (r *RecycleBinRepository) Pool() *pgxpool.Pool {
	return r.pool
}

func ComputeRecycleBinExpiry(deletedAt time.Time, retentionDays int, now time.Time) (time.Time, int) {
	if retentionDays <= 0 {
		retentionDays = DefaultRecycleBinRetentionDays
	}
	expiresAt := deletedAt.UTC().Add(time.Duration(retentionDays) * 24 * time.Hour)
	diff := expiresAt.Sub(now.UTC())
	if diff <= 0 {
		return expiresAt, 0
	}
	remaining := int(math.Ceil(diff.Hours() / 24.0))
	if remaining < 0 {
		remaining = 0
	}
	return expiresAt, remaining
}

func (r *RecycleBinRepository) ListItems(
	ctx context.Context,
	user *auth.AuthUser,
	entityTypeFilter string,
	retentionDays int,
) (RecycleBinListResult, error) {
	if err := RequirePool(r.pool); err != nil {
		return RecycleBinListResult{}, err
	}
	if retentionDays <= 0 {
		retentionDays = DefaultRecycleBinRetentionDays
	}

	now := time.Now().UTC()
	var (
		assignments []RecycleBinItem
		lessonPlans []RecycleBinItem
		announces   []RecycleBinItem
		docs        []RecycleBinItem
		err         error
	)

	if assignments, err = r.listDeletedAssignments(ctx, user, retentionDays, now); err != nil {
		return RecycleBinListResult{}, err
	}
	if lessonPlans, err = r.listDeletedLessonPlans(ctx, user, retentionDays, now); err != nil {
		return RecycleBinListResult{}, err
	}
	if announces, err = r.listDeletedAnnouncements(ctx, user, retentionDays, now); err != nil {
		return RecycleBinListResult{}, err
	}
	if docs, err = r.listDeletedDocuments(ctx, user, retentionDays, now); err != nil {
		return RecycleBinListResult{}, err
	}

	counts := RecycleBinCounts{
		Assignment:       len(assignments),
		LessonPlan:       len(lessonPlans),
		Announcement:     len(announces),
		TextbookDocument: len(docs),
	}
	counts.All = counts.Assignment + counts.LessonPlan + counts.Announcement + counts.TextbookDocument

	filter := strings.TrimSpace(strings.ToLower(entityTypeFilter))
	combined := make([]RecycleBinItem, 0, counts.All)
	switch filter {
	case RecycleEntityAssignment:
		combined = append(combined, assignments...)
	case RecycleEntityLessonPlan:
		combined = append(combined, lessonPlans...)
	case RecycleEntityAnnouncement:
		combined = append(combined, announces...)
	case RecycleEntityTextbookDocument:
		combined = append(combined, docs...)
	default:
		combined = append(combined, assignments...)
		combined = append(combined, lessonPlans...)
		combined = append(combined, announces...)
		combined = append(combined, docs...)
	}

	sort.Slice(combined, func(i, j int) bool {
		if !combined[i].deletedAtTime.Equal(combined[j].deletedAtTime) {
			return combined[i].deletedAtTime.After(combined[j].deletedAtTime)
		}
		return combined[i].ID < combined[j].ID
	})

	return RecycleBinListResult{
		Items:         combined,
		Counts:        counts,
		RetentionDays: retentionDays,
	}, nil
}

func (r *RecycleBinRepository) listDeletedAssignments(
	ctx context.Context,
	user *auth.AuthUser,
	retentionDays int,
	now time.Time,
) ([]RecycleBinItem, error) {
	var (
		query string
		args  []any
	)
	base := `
		SELECT a.id, a.title_zh, a.title_en, a.assignment_type, a.class_id,
		       gc.class_name, gc.class_name_en,
		       a.deleted_at, a.deleted_by,
		       u.display_name, u.display_name_en,
		       (SELECT COUNT(*)::int FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('submitted', 'graded', 'late')) AS submission_count
		FROM assignments a
		JOIN grades_classes gc ON gc.id = a.class_id
		LEFT JOIN users u ON u.id = a.deleted_by
	`
	if user.Role == "admin" {
		query = base + `
			WHERE gc.school_id = $1 AND a.deleted_at IS NOT NULL
			ORDER BY a.deleted_at DESC
			LIMIT 100`
		args = []any{user.SchoolID}
	} else {
		query = base + `
			WHERE gc.school_id = $1
			  AND a.deleted_at IS NOT NULL
			  AND (a.teacher_user_id = $2 OR ` + TeacherClassAccessPredicate("gc", "$2", "$1", false) + `)
			ORDER BY a.deleted_at DESC
			LIMIT 100`
		args = []any{user.SchoolID, user.ID}
	}

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("Failed to list deleted assignments")
	}
	defer rows.Close()

	items := make([]RecycleBinItem, 0)
	for rows.Next() {
		var (
			id, titleZh, titleEn, asgType, classID string
			className, classNameEn                 *string
			deletedAt                              time.Time
			deletedBy, deletedByName, deletedByEn  *string
			subCount                               int
		)
		if err := rows.Scan(
			&id, &titleZh, &titleEn, &asgType, &classID,
			&className, &classNameEn,
			&deletedAt, &deletedBy, &deletedByName, &deletedByEn,
			&subCount,
		); err != nil {
			continue
		}
		cid := classID
		expiresAt, remDays := ComputeRecycleBinExpiry(deletedAt, retentionDays, now)
		items = append(items, RecycleBinItem{
			ID:              id,
			EntityType:      RecycleEntityAssignment,
			TitleZh:         titleZh,
			TitleEn:         titleEn,
			Subtitle:        asgType,
			ClassID:         &cid,
			ClassName:       className,
			ClassNameEn:     classNameEn,
			DeletedAt:       FormatISO(deletedAt),
			DeletedBy:       deletedBy,
			DeletedByName:   deletedByName,
			DeletedByNameEn: deletedByEn,
			ExpiresAt:       FormatISO(expiresAt),
			RemainingDays:   remDays,
			Meta: map[string]any{
				"assignmentType":  asgType,
				"submissionCount": subCount,
			},
			deletedAtTime: deletedAt,
		})
	}
	return items, nil
}

func (r *RecycleBinRepository) listDeletedLessonPlans(
	ctx context.Context,
	user *auth.AuthUser,
	retentionDays int,
	now time.Time,
) ([]RecycleBinItem, error) {
	var (
		query string
		args  []any
	)
	base := `
		SELECT lp.id, lp.topic, lp.subject, lp.grade_level, lp.class_id,
		       gc.class_name, gc.class_name_en,
		       lp.deleted_at, lp.deleted_by,
		       u.display_name, u.display_name_en
		FROM lesson_plans lp
		LEFT JOIN grades_classes gc ON gc.id = lp.class_id
		LEFT JOIN users u ON u.id = lp.deleted_by
	`
	if user.Role == "admin" {
		query = base + `
			WHERE lp.school_id = $1 AND lp.deleted_at IS NOT NULL
			ORDER BY lp.deleted_at DESC
			LIMIT 100`
		args = []any{user.SchoolID}
	} else {
		query = base + `
			WHERE lp.school_id = $1 AND lp.teacher_user_id = $2 AND lp.deleted_at IS NOT NULL
			ORDER BY lp.deleted_at DESC
			LIMIT 100`
		args = []any{user.SchoolID, user.ID}
	}

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("Failed to list deleted lesson plans")
	}
	defer rows.Close()

	items := make([]RecycleBinItem, 0)
	for rows.Next() {
		var (
			id, topic, subject                    string
			gradeLevel                            int
			classID, className, classNameEn       *string
			deletedAt                             time.Time
			deletedBy, deletedByName, deletedByEn *string
		)
		if err := rows.Scan(
			&id, &topic, &subject, &gradeLevel, &classID,
			&className, &classNameEn,
			&deletedAt, &deletedBy, &deletedByName, &deletedByEn,
		); err != nil {
			continue
		}
		expiresAt, remDays := ComputeRecycleBinExpiry(deletedAt, retentionDays, now)
		items = append(items, RecycleBinItem{
			ID:              id,
			EntityType:      RecycleEntityLessonPlan,
			TitleZh:         topic,
			TitleEn:         topic,
			Subtitle:        subject,
			ClassID:         classID,
			ClassName:       className,
			ClassNameEn:     classNameEn,
			DeletedAt:       FormatISO(deletedAt),
			DeletedBy:       deletedBy,
			DeletedByName:   deletedByName,
			DeletedByNameEn: deletedByEn,
			ExpiresAt:       FormatISO(expiresAt),
			RemainingDays:   remDays,
			Meta: map[string]any{
				"subject":    subject,
				"gradeLevel": gradeLevel,
			},
			deletedAtTime: deletedAt,
		})
	}
	return items, nil
}

func (r *RecycleBinRepository) listDeletedAnnouncements(
	ctx context.Context,
	user *auth.AuthUser,
	retentionDays int,
	now time.Time,
) ([]RecycleBinItem, error) {
	var (
		query string
		args  []any
	)
	base := `
		SELECT an.id, an.title_zh, an.title_en, an.audience, an.priority, an.class_id,
		       gc.class_name, gc.class_name_en,
		       an.deleted_at, an.deleted_by,
		       u.display_name, u.display_name_en
		FROM announcements an
		LEFT JOIN grades_classes gc ON gc.id = an.class_id
		LEFT JOIN users u ON u.id = an.deleted_by
	`
	if user.Role == "admin" {
		query = base + `
			WHERE an.school_id = $1 AND an.deleted_at IS NOT NULL
			ORDER BY an.deleted_at DESC
			LIMIT 100`
		args = []any{user.SchoolID}
	} else {
		query = base + `
			WHERE an.school_id = $1
			  AND an.deleted_at IS NOT NULL
			  AND (
			    an.author_user_id = $2
			    OR (an.class_id IS NOT NULL AND ` + TeacherClassIDExistsPredicate("an.class_id", "$2", "$1", false) + `)
			  )
			ORDER BY an.deleted_at DESC
			LIMIT 100`
		args = []any{user.SchoolID, user.ID}
	}

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("Failed to list deleted announcements")
	}
	defer rows.Close()

	items := make([]RecycleBinItem, 0)
	for rows.Next() {
		var (
			id, titleZh, titleEn, audience, priority string
			classID, className, classNameEn          *string
			deletedAt                                time.Time
			deletedBy, deletedByName, deletedByEn    *string
		)
		if err := rows.Scan(
			&id, &titleZh, &titleEn, &audience, &priority, &classID,
			&className, &classNameEn,
			&deletedAt, &deletedBy, &deletedByName, &deletedByEn,
		); err != nil {
			continue
		}
		expiresAt, remDays := ComputeRecycleBinExpiry(deletedAt, retentionDays, now)
		items = append(items, RecycleBinItem{
			ID:              id,
			EntityType:      RecycleEntityAnnouncement,
			TitleZh:         titleZh,
			TitleEn:         titleEn,
			Subtitle:        audience,
			ClassID:         classID,
			ClassName:       className,
			ClassNameEn:     classNameEn,
			DeletedAt:       FormatISO(deletedAt),
			DeletedBy:       deletedBy,
			DeletedByName:   deletedByName,
			DeletedByNameEn: deletedByEn,
			ExpiresAt:       FormatISO(expiresAt),
			RemainingDays:   remDays,
			Meta: map[string]any{
				"audience": audience,
				"priority": priority,
			},
			deletedAtTime: deletedAt,
		})
	}
	return items, nil
}

func (r *RecycleBinRepository) listDeletedDocuments(
	ctx context.Context,
	user *auth.AuthUser,
	retentionDays int,
	now time.Time,
) ([]RecycleBinItem, error) {
	var (
		query string
		args  []any
	)
	base := `
		SELECT td.id, td.filename, td.source_type, td.file_size, td.mime_type, td.class_id,
		       gc.class_name, gc.class_name_en,
		       td.deleted_at, td.deleted_by,
		       u.display_name, u.display_name_en
		FROM textbook_documents td
		LEFT JOIN grades_classes gc ON gc.id = td.class_id
		LEFT JOIN users u ON u.id = td.deleted_by
	`
	if user.Role == "admin" {
		query = base + `
			WHERE td.school_id = $1 AND td.deleted_at IS NOT NULL
			ORDER BY td.deleted_at DESC
			LIMIT 100`
		args = []any{user.SchoolID}
	} else {
		query = base + `
			WHERE td.school_id = $1 AND td.uploader_user_id = $2 AND td.deleted_at IS NOT NULL
			ORDER BY td.deleted_at DESC
			LIMIT 100`
		args = []any{user.SchoolID, user.ID}
	}

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("Failed to list deleted textbook documents")
	}
	defer rows.Close()

	items := make([]RecycleBinItem, 0)
	for rows.Next() {
		var (
			id, filename, sourceType, mimeType    string
			fileSize                              int
			classID, className, classNameEn       *string
			deletedAt                             time.Time
			deletedBy, deletedByName, deletedByEn *string
		)
		if err := rows.Scan(
			&id, &filename, &sourceType, &fileSize, &mimeType, &classID,
			&className, &classNameEn,
			&deletedAt, &deletedBy, &deletedByName, &deletedByEn,
		); err != nil {
			continue
		}
		expiresAt, remDays := ComputeRecycleBinExpiry(deletedAt, retentionDays, now)
		items = append(items, RecycleBinItem{
			ID:              id,
			EntityType:      RecycleEntityTextbookDocument,
			TitleZh:         filename,
			TitleEn:         filename,
			Subtitle:        sourceType,
			ClassID:         classID,
			ClassName:       className,
			ClassNameEn:     classNameEn,
			DeletedAt:       FormatISO(deletedAt),
			DeletedBy:       deletedBy,
			DeletedByName:   deletedByName,
			DeletedByNameEn: deletedByEn,
			ExpiresAt:       FormatISO(expiresAt),
			RemainingDays:   remDays,
			Meta: map[string]any{
				"sourceType": sourceType,
				"fileSize":   fileSize,
				"mimeType":   mimeType,
			},
			deletedAtTime: deletedAt,
		})
	}
	return items, nil
}

func (r *RecycleBinRepository) GetDeletedRecordMeta(ctx context.Context, entityType, id string) (*RecycleBinRecordMeta, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		meta RecycleBinRecordMeta
		err  error
	)
	meta.EntityType = entityType

	switch entityType {
	case RecycleEntityAssignment:
		var classID string
		err = r.pool.QueryRow(
			ctx,
			`SELECT a.id, gc.school_id, a.class_id, a.teacher_user_id, a.title_zh, a.title_en, a.deleted_at, a.deleted_by
			 FROM assignments a
			 JOIN grades_classes gc ON gc.id = a.class_id
			 WHERE a.id = $1 AND a.deleted_at IS NOT NULL
			 LIMIT 1`,
			id,
		).Scan(&meta.ID, &meta.SchoolID, &classID, &meta.OwnerUserID, &meta.TitleZh, &meta.TitleEn, &meta.DeletedAt, &meta.DeletedBy)
		if err == nil {
			meta.ClassID = &classID
		}
	case RecycleEntityLessonPlan:
		err = r.pool.QueryRow(
			ctx,
			`SELECT id, school_id, class_id, teacher_user_id, topic, topic, deleted_at, deleted_by
			 FROM lesson_plans
			 WHERE id = $1 AND deleted_at IS NOT NULL
			 LIMIT 1`,
			id,
		).Scan(&meta.ID, &meta.SchoolID, &meta.ClassID, &meta.OwnerUserID, &meta.TitleZh, &meta.TitleEn, &meta.DeletedAt, &meta.DeletedBy)
	case RecycleEntityAnnouncement:
		err = r.pool.QueryRow(
			ctx,
			`SELECT id, school_id, class_id, author_user_id, title_zh, title_en, deleted_at, deleted_by
			 FROM announcements
			 WHERE id = $1 AND deleted_at IS NOT NULL
			 LIMIT 1`,
			id,
		).Scan(&meta.ID, &meta.SchoolID, &meta.ClassID, &meta.OwnerUserID, &meta.TitleZh, &meta.TitleEn, &meta.DeletedAt, &meta.DeletedBy)
	case RecycleEntityTextbookDocument:
		err = r.pool.QueryRow(
			ctx,
			`SELECT id, school_id, class_id, uploader_user_id, filename, filename, r2_key, deleted_at, deleted_by
			 FROM textbook_documents
			 WHERE id = $1 AND deleted_at IS NOT NULL
			 LIMIT 1`,
			id,
		).Scan(&meta.ID, &meta.SchoolID, &meta.ClassID, &meta.OwnerUserID, &meta.TitleZh, &meta.TitleEn, &meta.R2Key, &meta.DeletedAt, &meta.DeletedBy)
	default:
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Unsupported entity type")
	}

	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Recycled item not found")
		}
		return nil, apierror.Internal("Failed to load recycled item")
	}
	return &meta, nil
}

func (r *RecycleBinRepository) RestoreItemTx(ctx context.Context, tx pgx.Tx, entityType, id string) (int64, error) {
	var sql string
	switch entityType {
	case RecycleEntityAssignment:
		sql = `UPDATE assignments SET deleted_at = NULL, deleted_by = NULL WHERE id = $1 AND deleted_at IS NOT NULL`
	case RecycleEntityLessonPlan:
		sql = `UPDATE lesson_plans SET deleted_at = NULL, deleted_by = NULL WHERE id = $1 AND deleted_at IS NOT NULL`
	case RecycleEntityAnnouncement:
		sql = `UPDATE announcements SET deleted_at = NULL, deleted_by = NULL WHERE id = $1 AND deleted_at IS NOT NULL`
	case RecycleEntityTextbookDocument:
		sql = `UPDATE textbook_documents SET deleted_at = NULL, deleted_by = NULL WHERE id = $1 AND deleted_at IS NOT NULL`
	default:
		return 0, apierror.BadRequest("VALIDATION_ERROR", "Unsupported entity type")
	}
	tag, err := tx.Exec(ctx, sql, id)
	if err != nil {
		return 0, apierror.Internal("Failed to restore recycled item")
	}
	return tag.RowsAffected(), nil
}

func (r *RecycleBinRepository) PermanentDeleteItemTx(ctx context.Context, tx pgx.Tx, entityType, id string) (int64, error) {
	var sql string
	switch entityType {
	case RecycleEntityAssignment:
		sql = `DELETE FROM assignments WHERE id = $1 AND deleted_at IS NOT NULL`
	case RecycleEntityLessonPlan:
		sql = `DELETE FROM lesson_plans WHERE id = $1 AND deleted_at IS NOT NULL`
	case RecycleEntityAnnouncement:
		sql = `DELETE FROM announcements WHERE id = $1 AND deleted_at IS NOT NULL`
	case RecycleEntityTextbookDocument:
		sql = `DELETE FROM textbook_documents WHERE id = $1 AND deleted_at IS NOT NULL`
	default:
		return 0, apierror.BadRequest("VALIDATION_ERROR", "Unsupported entity type")
	}
	tag, err := tx.Exec(ctx, sql, id)
	if err != nil {
		return 0, apierror.Internal("Failed to permanently delete item")
	}
	return tag.RowsAffected(), nil
}

// PurgeExpired permanently removes records soft-deleted more than retentionDays ago.
// If schoolID is non-empty, restricts cleanup to that school (used for admin manual purge).
func (r *RecycleBinRepository) PurgeExpired(ctx context.Context, retentionDays int, schoolID string) (PurgeExpiredResult, error) {
	if err := RequirePool(r.pool); err != nil {
		return PurgeExpiredResult{}, err
	}
	if retentionDays <= 0 {
		retentionDays = DefaultRecycleBinRetentionDays
	}
	cutoff := time.Now().UTC().Add(-time.Duration(retentionDays) * 24 * time.Hour)
	scopedSchool := strings.TrimSpace(schoolID)

	var res PurgeExpiredResult
	err := WithTxInternal(
		ctx,
		r.pool,
		"Failed to start recycle bin purge transaction",
		"Failed to commit recycle bin purge transaction",
		func(tx pgx.Tx) error {
			if scopedSchool != "" {
				tag, err := tx.Exec(
					ctx,
					`DELETE FROM assignments a
					 USING grades_classes gc
					 WHERE a.class_id = gc.id
					   AND gc.school_id = $1
					   AND a.deleted_at IS NOT NULL
					   AND a.deleted_at < $2`,
					scopedSchool, cutoff,
				)
				if err != nil {
					return apierror.Internal("Failed to purge expired assignments")
				}
				res.Assignments = tag.RowsAffected()

				tag, err = tx.Exec(
					ctx,
					`DELETE FROM lesson_plans WHERE school_id = $1 AND deleted_at IS NOT NULL AND deleted_at < $2`,
					scopedSchool, cutoff,
				)
				if err != nil {
					return apierror.Internal("Failed to purge expired lesson plans")
				}
				res.LessonPlans = tag.RowsAffected()

				tag, err = tx.Exec(
					ctx,
					`DELETE FROM announcements WHERE school_id = $1 AND deleted_at IS NOT NULL AND deleted_at < $2`,
					scopedSchool, cutoff,
				)
				if err != nil {
					return apierror.Internal("Failed to purge expired announcements")
				}
				res.Announcements = tag.RowsAffected()

				tag, err = tx.Exec(
					ctx,
					`DELETE FROM textbook_documents WHERE school_id = $1 AND deleted_at IS NOT NULL AND deleted_at < $2`,
					scopedSchool, cutoff,
				)
				if err != nil {
					return apierror.Internal("Failed to purge expired textbook documents")
				}
				res.TextbookDocuments = tag.RowsAffected()
			} else {
				tag, err := tx.Exec(ctx, `DELETE FROM assignments WHERE deleted_at IS NOT NULL AND deleted_at < $1`, cutoff)
				if err != nil {
					return apierror.Internal("Failed to purge expired assignments")
				}
				res.Assignments = tag.RowsAffected()

				tag, err = tx.Exec(ctx, `DELETE FROM lesson_plans WHERE deleted_at IS NOT NULL AND deleted_at < $1`, cutoff)
				if err != nil {
					return apierror.Internal("Failed to purge expired lesson plans")
				}
				res.LessonPlans = tag.RowsAffected()

				tag, err = tx.Exec(ctx, `DELETE FROM announcements WHERE deleted_at IS NOT NULL AND deleted_at < $1`, cutoff)
				if err != nil {
					return apierror.Internal("Failed to purge expired announcements")
				}
				res.Announcements = tag.RowsAffected()

				tag, err = tx.Exec(ctx, `DELETE FROM textbook_documents WHERE deleted_at IS NOT NULL AND deleted_at < $1`, cutoff)
				if err != nil {
					return apierror.Internal("Failed to purge expired textbook documents")
				}
				res.TextbookDocuments = tag.RowsAffected()
			}

			res.Total = res.Assignments + res.LessonPlans + res.Announcements + res.TextbookDocuments
			return nil
		},
	)
	return res, err
}
