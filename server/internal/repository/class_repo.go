package repository

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// ErrCrossSchoolEnrollment indicates the target class and student do not belong to the same school.
var ErrCrossSchoolEnrollment = errors.New("cross-school class enrollment forbidden")

// ClassRepository handles PostgreSQL persistence for classes, invite codes, enrollments,
// student rosters, and class_roster_audit_logs.
type ClassRepository struct {
	pool *pgxpool.Pool
}

func NewClassRepository(pool *pgxpool.Pool) *ClassRepository {
	return &ClassRepository{pool: pool}
}

type ClassTeacherSummary struct {
	ID            string `json:"id"`
	ClassID       string `json:"classId"`
	TeacherUserID string `json:"teacherUserId"`
	DisplayName   string `json:"displayName"`
	DisplayNameEn string `json:"displayNameEn"`
	Email         string `json:"email"`
	Role          string `json:"role"`
	SubjectLabel  string `json:"subjectLabel"`
	AddedBy       string `json:"addedBy,omitempty"`
	CreatedAt     string `json:"createdAt"`
}

type SchoolClassSummary struct {
	ID                  string                `json:"id"`
	Stage               string                `json:"stage"`
	GradeLevel          int                   `json:"gradeLevel"`
	ClassName           string                `json:"className"`
	ClassNameEn         string                `json:"classNameEn"`
	Subject             string                `json:"subject,omitempty"`
	AcademicYear        string                `json:"academicYear"`
	HomeroomTeacherID   string                `json:"homeroomTeacherId,omitempty"`
	InviteCode          string                `json:"inviteCode,omitempty"`
	StudentCount        int                   `json:"studentCount"`
	ArchivedAt          *string               `json:"archivedAt,omitempty"`
	ArchivedBy          string                `json:"archivedBy,omitempty"`
	PromotedFromClassID string                `json:"promotedFromClassId,omitempty"`
	MyRole              string                `json:"myRole,omitempty"`
	Teachers            []ClassTeacherSummary `json:"teachers,omitempty"`
}

type ClassStudentExportRow struct {
	StudentID         string
	DisplayName       string
	DisplayNameEn     string
	Email             string
	EnrolledAt        string
	ParentLinkedCount int
}

type MatchedTeacherRow struct {
	ID            string
	SchoolID      string
	Email         string
	DisplayName   string
	DisplayNameEn string
	Role          string
	Status        string
}

type PromoteClassRepoParams struct {
	SchoolID           string
	SourceClassID      string
	NewClassID         string
	NewInviteID        string
	NewInviteCode      string
	Stage              string
	GradeLevel         int
	ClassName          string
	ClassNameEn        string
	Subject            string
	AcademicYear       string
	ActorID            string
	CopyStudyGroups    bool
	ArchiveSourceClass bool
}

type PromoteClassRepoResult struct {
	NewClass          *SchoolClassSummary
	InviteCode        *ClassInviteCodeInfo
	CopiedStudents    int
	CopiedStudyGroups int
	SourceArchived    bool
}

type ClassInviteCodeInfo struct {
	ID        string  `json:"id"`
	ClassID   string  `json:"classId"`
	Code      string  `json:"code"`
	IsActive  bool    `json:"isActive"`
	UseCount  int     `json:"useCount"`
	MaxUses   *int    `json:"maxUses"`
	ExpiresAt *string `json:"expiresAt"`
	CreatedAt string  `json:"createdAt"`
}

type ClassStudentSummary struct {
	StudentID     string `json:"studentId"`
	DisplayName   string `json:"displayName"`
	DisplayNameEn string `json:"displayNameEn"`
	Email         string `json:"email"`
	EnrolledAt    string `json:"enrolledAt"`
}

type ActiveInviteRecord struct {
	ID            string
	ClassID       string
	SchoolID      string
	MaxUses       *int
	UseCount      int
	ExpiresAt     *time.Time
	ClassArchived bool
}

type MatchedStudentRow struct {
	ID            string
	Email         string
	DisplayName   string
	DisplayNameEn string
}

func (r *ClassRepository) GetUserClassRole(ctx context.Context, user *auth.AuthUser, classID string) (string, error) {
	if user == nil || classID == "" {
		return "", nil
	}
	if user.Role == "admin" {
		if user.SchoolID == "" {
			return "", nil
		}
		if err := RequirePool(r.pool); err != nil {
			return "", err
		}
		var id string
		err := r.pool.QueryRow(
			ctx,
			`SELECT id FROM grades_classes WHERE id = $1 AND school_id = $2 LIMIT 1`,
			classID, user.SchoolID,
		).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", nil
		}
		if err != nil {
			return "", err
		}
		return "admin", nil
	}
	if user.Role != "teacher" {
		return "", nil
	}
	if user.SchoolID == "" {
		return "", nil
	}
	if err := RequirePool(r.pool); err != nil {
		return "", err
	}
	var (
		homeroomID string
		collabRole string
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT COALESCE(gc.homeroom_teacher_id, ''),
		        COALESCE((SELECT ct.role FROM class_teachers ct WHERE ct.class_id = gc.id AND ct.teacher_user_id = $2 LIMIT 1), '')
		 FROM grades_classes gc
		 WHERE gc.id = $1 AND gc.school_id = $3
		 LIMIT 1`,
		classID, user.ID, user.SchoolID,
	).Scan(&homeroomID, &collabRole)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if homeroomID == user.ID || collabRole == "homeroom" {
		return "homeroom", nil
	}
	return collabRole, nil
}

func (r *ClassRepository) IsTeacherOfClass(ctx context.Context, user *auth.AuthUser, classID string) (bool, error) {
	role, err := r.GetUserClassRole(ctx, user, classID)
	if err != nil {
		return false, err
	}
	return role != "", nil
}

// ListTeacherClassRoles 批量查询教师或管理员对一组班级的角色映射（classID -> role）。
func (r *ClassRepository) ListTeacherClassRoles(ctx context.Context, user *auth.AuthUser, classIDs []string) (map[string]string, error) {
	return NewClassAccessScope(r.pool).ListTeacherClassRoles(ctx, user, classIDs)
}

// ListClassCollaboratorTeacherIDs 统一获取班级全部关联教师 ID 列表（班主任、协作者与存量课程教师）。
func (r *ClassRepository) ListClassCollaboratorTeacherIDs(ctx context.Context, schoolID, classID string) ([]string, error) {
	return NewClassAccessScope(r.pool).ListClassCollaboratorTeacherIDs(ctx, schoolID, classID)
}

// CanTeacherReadClass 校验教师或管理员是否具备指定班级的读取权限。
func (r *ClassRepository) CanTeacherReadClass(ctx context.Context, user *auth.AuthUser, classID string, includeTimetableSlots bool) (bool, error) {
	return NewClassAccessScope(r.pool).CanTeacherReadClass(ctx, user, classID, includeTimetableSlots)
}

func (r *ClassRepository) IsTeacherOfStudent(ctx context.Context, user *auth.AuthUser, studentID string) (bool, error) {
	if user == nil {
		return false, nil
	}
	if user.Role == "admin" {
		if user.SchoolID == "" {
			return false, nil
		}
		if err := RequirePool(r.pool); err != nil {
			return false, err
		}
		var id string
		err := r.pool.QueryRow(
			ctx,
			`SELECT id FROM users WHERE id = $1 AND school_id = $2 AND role = 'student' LIMIT 1`,
			studentID, user.SchoolID,
		).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		return true, nil
	}
	if user.Role != "teacher" {
		return false, nil
	}
	return NewClassAccessScope(r.pool).IsTeacherOfStudentInSchool(ctx, user.SchoolID, user.ID, studentID)
}

func (r *ClassRepository) CanReadClass(ctx context.Context, user *auth.AuthUser, classID string) (bool, error) {
	if user == nil {
		return false, nil
	}
	if user.Role == "admin" {
		return r.IsTeacherOfClass(ctx, user, classID)
	}
	if user.Role == "teacher" {
		return r.IsTeacherOfClass(ctx, user, classID)
	}
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	if user.Role == "student" {
		var id string
		err := r.pool.QueryRow(
			ctx,
			`SELECT ce.id
			 FROM class_enrollments ce
			 JOIN grades_classes gc ON gc.id = ce.class_id
			 WHERE ce.class_id = $1 AND ce.student_user_id = $2 AND gc.school_id = $3
			 LIMIT 1`,
			classID, user.ID, user.SchoolID,
		).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return err == nil, err
	}
	if user.Role == "parent" {
		var id string
		err := r.pool.QueryRow(
			ctx,
			`SELECT ce.id
			 FROM parent_student_links psl
			 JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
			 JOIN grades_classes gc ON gc.id = ce.class_id
			 WHERE psl.parent_user_id = $1 AND ce.class_id = $2 AND gc.school_id = $3
			 LIMIT 1`,
			user.ID, classID, user.SchoolID,
		).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return err == nil, err
	}
	return false, nil
}

func (r *ClassRepository) ListClassesForUser(ctx context.Context, user *auth.AuthUser) ([]SchoolClassSummary, error) {
	return r.ListClassesForUserByStatus(ctx, user, "active")
}

func archiveFilterSQL(status string) string {
	switch status {
	case "archived":
		return " AND gc.archived_at IS NOT NULL"
	case "all":
		return ""
	default:
		return " AND gc.archived_at IS NULL"
	}
}

func (r *ClassRepository) ListClassesForUserByStatus(ctx context.Context, user *auth.AuthUser, status string) ([]SchoolClassSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	filterClause := archiveFilterSQL(status)

	if user.Role == "admin" || user.Role == "teacher" {
		var (
			rows pgx.Rows
			err  error
		)
		if user.Role == "admin" {
			rows, err = r.pool.Query(
				ctx,
				`SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en,
				        COALESCE(gc.subject, ''), gc.academic_year, COALESCE(gc.homeroom_teacher_id, ''),
				        COALESCE((SELECT code FROM class_invite_codes ic WHERE ic.class_id = gc.id AND ic.is_active = 1 ORDER BY ic.created_at DESC LIMIT 1), ''),
				        COALESCE(sc.student_count, 0),
				        gc.archived_at, COALESCE(gc.archived_by, ''), COALESCE(gc.promoted_from_class_id, ''),
				        'admin'
				 FROM grades_classes gc
				 LEFT JOIN LATERAL (
				   SELECT COUNT(DISTINCT student_user_id) AS student_count
				   FROM class_enrollments ce
				   WHERE ce.class_id = gc.id
				 ) sc ON TRUE
				 WHERE gc.school_id = $1`+filterClause+`
				 ORDER BY
				   CASE WHEN gc.archived_at IS NULL THEN 0 ELSE 1 END ASC,
				   gc.academic_year DESC,
				   CASE WHEN COALESCE(sc.student_count, 0) > 0 THEN 0 ELSE 1 END ASC,
				   gc.created_at DESC,
				   gc.id ASC`,
				user.SchoolID,
			)
		} else {
			rows, err = r.pool.Query(
				ctx,
				`SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en,
				        COALESCE(gc.subject, ''), gc.academic_year, COALESCE(gc.homeroom_teacher_id, ''),
				        COALESCE((SELECT code FROM class_invite_codes ic WHERE ic.class_id = gc.id AND ic.is_active = 1 ORDER BY ic.created_at DESC LIMIT 1), ''),
				        COALESCE(sc.student_count, 0),
				        gc.archived_at, COALESCE(gc.archived_by, ''), COALESCE(gc.promoted_from_class_id, ''),
				        CASE
				          WHEN gc.homeroom_teacher_id = $2 THEN 'homeroom'
				          ELSE COALESCE((SELECT ct.role FROM class_teachers ct WHERE ct.class_id = gc.id AND ct.teacher_user_id = $2 LIMIT 1), 'subject_teacher')
				        END
				 FROM grades_classes gc
				 LEFT JOIN LATERAL (
				   SELECT COUNT(DISTINCT student_user_id) AS student_count
				   FROM class_enrollments ce
				   WHERE ce.class_id = gc.id
				 ) sc ON TRUE
				 WHERE gc.school_id = $1
				   AND (
				     gc.homeroom_teacher_id = $2
				     OR EXISTS (
				       SELECT 1 FROM class_teachers ct
				       WHERE ct.class_id = gc.id AND ct.teacher_user_id = $2
				     )
				   )`+filterClause+`
				 ORDER BY
				   CASE WHEN gc.archived_at IS NULL THEN 0 ELSE 1 END ASC,
				   gc.academic_year DESC,
				   CASE WHEN COALESCE(sc.student_count, 0) > 0 THEN 0 ELSE 1 END ASC,
				   CASE WHEN gc.homeroom_teacher_id = $2 THEN 0 ELSE 1 END ASC,
				   gc.created_at DESC,
				   gc.id ASC`,
				user.SchoolID, user.ID,
			)
		}
		if err != nil {
			return nil, err
		}
		defer rows.Close()

		classes := make([]SchoolClassSummary, 0)
		classIDs := make([]string, 0)
		for rows.Next() {
			var (
				c          SchoolClassSummary
				archivedAt *time.Time
			)
			if err := rows.Scan(
				&c.ID, &c.Stage, &c.GradeLevel, &c.ClassName, &c.ClassNameEn,
				&c.Subject, &c.AcademicYear, &c.HomeroomTeacherID, &c.InviteCode, &c.StudentCount,
				&archivedAt, &c.ArchivedBy, &c.PromotedFromClassID, &c.MyRole,
			); err != nil {
				return nil, err
			}
			c.ArchivedAt = FormatISOPtr(archivedAt)
			classes = append(classes, c)
			classIDs = append(classIDs, c.ID)
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}

		if len(classIDs) > 0 {
			teachersMap, err := r.listTeachersByClassIDs(ctx, classIDs)
			if err != nil {
				return nil, err
			}
			for i := range classes {
				if list, ok := teachersMap[classes[i].ID]; ok {
					classes[i].Teachers = list
				} else {
					classes[i].Teachers = []ClassTeacherSummary{}
				}
			}
		}
		return classes, nil
	}

	if user.Role == "student" {
		rows, err := r.pool.Query(
			ctx,
			`SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en,
			        COALESCE(gc.subject, ''), gc.academic_year, COALESCE(gc.homeroom_teacher_id, ''),
			        (SELECT COUNT(DISTINCT ce2.student_user_id) FROM class_enrollments ce2 WHERE ce2.class_id = gc.id),
			        gc.archived_at, COALESCE(gc.archived_by, ''), COALESCE(gc.promoted_from_class_id, '')
			 FROM class_enrollments ce
			 JOIN grades_classes gc ON gc.id = ce.class_id
			 WHERE ce.student_user_id = $1`+filterClause+`
			 ORDER BY ce.created_at DESC`,
			user.ID,
		)
		if err != nil {
			return nil, err
		}
		defer rows.Close()

		classes := make([]SchoolClassSummary, 0)
		for rows.Next() {
			var (
				c          SchoolClassSummary
				archivedAt *time.Time
			)
			if err := rows.Scan(
				&c.ID, &c.Stage, &c.GradeLevel, &c.ClassName, &c.ClassNameEn,
				&c.Subject, &c.AcademicYear, &c.HomeroomTeacherID, &c.StudentCount,
				&archivedAt, &c.ArchivedBy, &c.PromotedFromClassID,
			); err != nil {
				return nil, err
			}
			c.ArchivedAt = FormatISOPtr(archivedAt)
			classes = append(classes, c)
		}
		return classes, rows.Err()
	}

	return []SchoolClassSummary{}, nil
}

func (r *ClassRepository) listTeachersByClassIDs(ctx context.Context, classIDs []string) (map[string][]ClassTeacherSummary, error) {
	result := make(map[string][]ClassTeacherSummary, len(classIDs))
	if len(classIDs) == 0 {
		return result, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT ct.id, ct.class_id, ct.teacher_user_id, u.display_name, u.display_name_en, u.email,
		        ct.role, COALESCE(ct.subject_label, ''), COALESCE(ct.added_by, ''), ct.created_at
		 FROM class_teachers ct
		 JOIN users u ON u.id = ct.teacher_user_id
		 WHERE ct.class_id = ANY($1)
		 ORDER BY
		   CASE ct.role WHEN 'homeroom' THEN 1 WHEN 'subject_teacher' THEN 2 ELSE 3 END ASC,
		   ct.created_at ASC`,
		classIDs,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var (
			t         ClassTeacherSummary
			createdAt time.Time
		)
		if err := rows.Scan(
			&t.ID, &t.ClassID, &t.TeacherUserID, &t.DisplayName, &t.DisplayNameEn, &t.Email,
			&t.Role, &t.SubjectLabel, &t.AddedBy, &createdAt,
		); err != nil {
			return nil, err
		}
		t.CreatedAt = FormatISO(createdAt)
		result[t.ClassID] = append(result[t.ClassID], t)
	}
	return result, rows.Err()
}

func (r *ClassRepository) CreateClassWithInvite(
	ctx context.Context,
	schoolID, classID, stage string,
	gradeLevel int,
	className, classNameEn, subject, academicYear, teacherID, inviteID, code string,
) (*SchoolClassSummary, *ClassInviteCodeInfo, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, nil, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	_, err = tx.Exec(
		ctx,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
		classID, schoolID, stage, gradeLevel, className, classNameEn, subject, academicYear, teacherID,
	)
	if err != nil {
		return nil, nil, err
	}

	_, err = tx.Exec(
		ctx,
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by)
		 VALUES ($1, $2, $3, 'homeroom', $4, $5)
		 ON CONFLICT (class_id, teacher_user_id) DO NOTHING`,
		auth.NewID("ct", 10), classID, teacherID, subject, teacherID,
	)
	if err != nil {
		return nil, nil, err
	}

	var createdAt time.Time
	err = tx.QueryRow(
		ctx,
		`INSERT INTO class_invite_codes (id, class_id, code, created_by, is_active)
		 VALUES ($1, $2, $3, $4, 1)
		 RETURNING created_at`,
		inviteID, classID, code, teacherID,
	).Scan(&createdAt)
	if err != nil {
		return nil, nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, nil, err
	}

	return &SchoolClassSummary{
			ID:                classID,
			Stage:             stage,
			GradeLevel:        gradeLevel,
			ClassName:         className,
			ClassNameEn:       classNameEn,
			Subject:           subject,
			AcademicYear:      academicYear,
			HomeroomTeacherID: teacherID,
			InviteCode:        code,
			StudentCount:      0,
		}, &ClassInviteCodeInfo{
			ID:        inviteID,
			ClassID:   classID,
			Code:      code,
			IsActive:  true,
			UseCount:  0,
			MaxUses:   nil,
			ExpiresAt: nil,
			CreatedAt: FormatISO(createdAt),
		}, nil
}

func (r *ClassRepository) FindLatestInviteCode(ctx context.Context, classID string) (*ClassInviteCodeInfo, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		info      ClassInviteCodeInfo
		isActive  int
		expiresAt *time.Time
		createdAt time.Time
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, class_id, code, is_active, use_count, max_uses, expires_at, created_at
		 FROM class_invite_codes
		 WHERE class_id = $1
		 ORDER BY is_active DESC, created_at DESC
		 LIMIT 1`,
		classID,
	).Scan(&info.ID, &info.ClassID, &info.Code, &isActive, &info.UseCount, &info.MaxUses, &expiresAt, &createdAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	info.IsActive = isActive == 1
	info.ExpiresAt = FormatISOPtr(expiresAt)
	info.CreatedAt = FormatISO(createdAt)
	return &info, nil
}

func (r *ClassRepository) RotateInviteCode(ctx context.Context, classID, inviteID, code, createdBy string) (*ClassInviteCodeInfo, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `UPDATE class_invite_codes SET is_active = 0 WHERE class_id = $1`, classID); err != nil {
		return nil, err
	}

	var createdAt time.Time
	err = tx.QueryRow(
		ctx,
		`INSERT INTO class_invite_codes (id, class_id, code, created_by, is_active)
		 VALUES ($1, $2, $3, $4, 1)
		 RETURNING created_at`,
		inviteID, classID, code, createdBy,
	).Scan(&createdAt)
	if err != nil {
		return nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &ClassInviteCodeInfo{
		ID:        inviteID,
		ClassID:   classID,
		Code:      code,
		IsActive:  true,
		UseCount:  0,
		MaxUses:   nil,
		ExpiresAt: nil,
		CreatedAt: FormatISO(createdAt),
	}, nil
}

func (r *ClassRepository) UpdateInviteCode(
	ctx context.Context,
	inviteID string,
	isActive bool,
	maxUses *int,
	expiresAt *time.Time,
) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	activeInt := 0
	if isActive {
		activeInt = 1
	}
	_, err := r.pool.Exec(
		ctx,
		`UPDATE class_invite_codes
		 SET is_active = $1, max_uses = $2, expires_at = $3
		 WHERE id = $4`,
		activeInt, maxUses, expiresAt, inviteID,
	)
	return err
}

func (r *ClassRepository) FindActiveInviteByCode(ctx context.Context, upperCode string) (*ActiveInviteRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var rec ActiveInviteRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT ic.id, ic.class_id, COALESCE(gc.school_id, ''), ic.max_uses, ic.use_count, ic.expires_at, (gc.archived_at IS NOT NULL)
		 FROM class_invite_codes ic
		 JOIN grades_classes gc ON gc.id = ic.class_id
		 WHERE UPPER(ic.code) = $1 AND ic.is_active = 1
		 LIMIT 1`,
		upperCode,
	).Scan(&rec.ID, &rec.ClassID, &rec.SchoolID, &rec.MaxUses, &rec.UseCount, &rec.ExpiresAt, &rec.ClassArchived)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (r *ClassRepository) IsInviteCodeForArchivedClass(ctx context.Context, upperCode, schoolID string) (bool, error) {
	if strings.TrimSpace(schoolID) == "" {
		return false, nil
	}
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var archived bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT (gc.archived_at IS NOT NULL)
		 FROM class_invite_codes ic
		 JOIN grades_classes gc ON gc.id = ic.class_id
		 WHERE UPPER(ic.code) = $1 AND gc.school_id = $2
		 ORDER BY ic.created_at DESC
		 LIMIT 1`,
		upperCode, schoolID,
	).Scan(&archived)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return archived, err
}

func (r *ClassRepository) EnrollStudentByInvite(
	ctx context.Context,
	enrollmentID, classID, studentID, inviteID, code string,
) (alreadyEnrolled bool, err error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var sameSchool int
	err = tx.QueryRow(
		ctx,
		`SELECT 1
		 FROM grades_classes gc
		 JOIN users u ON u.id = $2
		 WHERE gc.id = $1
		   AND COALESCE(gc.school_id, '') <> ''
		   AND gc.school_id = u.school_id
		 LIMIT 1`,
		classID, studentID,
	).Scan(&sameSchool)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, ErrCrossSchoolEnrollment
	}
	if err != nil {
		return false, err
	}

	var existingID string
	err = tx.QueryRow(
		ctx,
		`SELECT id FROM class_enrollments WHERE class_id = $1 AND student_user_id = $2 LIMIT 1`,
		classID, studentID,
	).Scan(&existingID)
	if err == nil {
		return true, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return false, err
	}

	_, err = tx.Exec(
		ctx,
		`INSERT INTO class_enrollments (id, class_id, student_user_id, enrolled_via_code)
		 VALUES ($1, $2, $3, $4)`,
		enrollmentID, classID, studentID, code,
	)
	if err != nil {
		return false, err
	}

	_, err = tx.Exec(
		ctx,
		`UPDATE class_invite_codes SET use_count = use_count + 1 WHERE id = $1`,
		inviteID,
	)
	if err != nil {
		return false, err
	}

	_, err = tx.Exec(
		ctx,
		`UPDATE role_profiles SET class_id = COALESCE(class_id, $1) WHERE user_id = $2`,
		classID, studentID,
	)
	if err != nil {
		return false, err
	}

	return false, tx.Commit(ctx)
}

func (r *ClassRepository) GetClassSummaryByID(ctx context.Context, classID string) (*SchoolClassSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		c          SchoolClassSummary
		archivedAt *time.Time
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en,
		        COALESCE(gc.subject, ''), gc.academic_year, COALESCE(gc.homeroom_teacher_id, ''),
		        COALESCE((SELECT code FROM class_invite_codes ic WHERE ic.class_id = gc.id AND ic.is_active = 1 ORDER BY ic.created_at DESC LIMIT 1), ''),
		        (SELECT COUNT(DISTINCT ce.student_user_id) FROM class_enrollments ce WHERE ce.class_id = gc.id),
		        gc.archived_at, COALESCE(gc.archived_by, ''), COALESCE(gc.promoted_from_class_id, '')
		 FROM grades_classes gc
		 WHERE gc.id = $1
		 LIMIT 1`,
		classID,
	).Scan(
		&c.ID, &c.Stage, &c.GradeLevel, &c.ClassName, &c.ClassNameEn,
		&c.Subject, &c.AcademicYear, &c.HomeroomTeacherID, &c.InviteCode, &c.StudentCount,
		&archivedAt, &c.ArchivedBy, &c.PromotedFromClassID,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	c.ArchivedAt = FormatISOPtr(archivedAt)
	return &c, nil
}

func (r *ClassRepository) ListClassStudents(ctx context.Context, classID string) ([]ClassStudentSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT ce.student_user_id, u.display_name, u.display_name_en, u.email, ce.created_at
		 FROM class_enrollments ce
		 JOIN users u ON u.id = ce.student_user_id
		 WHERE ce.class_id = $1
		 ORDER BY u.display_name ASC`,
		classID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	students := make([]ClassStudentSummary, 0)
	for rows.Next() {
		var (
			s          ClassStudentSummary
			enrolledAt time.Time
		)
		if err := rows.Scan(&s.StudentID, &s.DisplayName, &s.DisplayNameEn, &s.Email, &enrolledAt); err != nil {
			return nil, err
		}
		s.EnrolledAt = FormatISO(enrolledAt)
		students = append(students, s)
	}
	return students, rows.Err()
}

func (r *ClassRepository) RemoveStudentFromClass(ctx context.Context, classID, studentID string) (found bool, fallbackClassID *string, err error) {
	if err := RequirePool(r.pool); err != nil {
		return false, nil, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var existingID string
	err = tx.QueryRow(
		ctx,
		`SELECT id FROM class_enrollments WHERE class_id = $1 AND student_user_id = $2 LIMIT 1`,
		classID, studentID,
	).Scan(&existingID)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil, nil
	}
	if err != nil {
		return false, nil, err
	}

	if _, err := tx.Exec(ctx, `DELETE FROM class_enrollments WHERE class_id = $1 AND student_user_id = $2`, classID, studentID); err != nil {
		return false, nil, err
	}

	var remClass string
	err = tx.QueryRow(
		ctx,
		`SELECT class_id FROM class_enrollments WHERE student_user_id = $1 ORDER BY created_at DESC LIMIT 1`,
		studentID,
	).Scan(&remClass)
	if err == nil {
		fallbackClassID = &remClass
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return false, nil, err
	}

	if _, err := tx.Exec(
		ctx,
		`UPDATE role_profiles SET class_id = $1 WHERE user_id = $2 AND class_id = $3`,
		fallbackClassID, studentID, classID,
	); err != nil {
		return false, nil, err
	}

	return true, fallbackClassID, tx.Commit(ctx)
}

func (r *ClassRepository) FindSchoolStudentsByEmails(ctx context.Context, schoolID string, lowerEmails []string) ([]MatchedStudentRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, email, display_name, display_name_en
		 FROM users
		 WHERE school_id = $1 AND role = 'student' AND LOWER(email) = ANY($2)`,
		schoolID, lowerEmails,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]MatchedStudentRow, 0)
	for rows.Next() {
		var m MatchedStudentRow
		if err := rows.Scan(&m.ID, &m.Email, &m.DisplayName, &m.DisplayNameEn); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (r *ClassRepository) ListEnrolledStudentIDs(ctx context.Context, classID string) (map[string]struct{}, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `SELECT student_user_id FROM class_enrollments WHERE class_id = $1`, classID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	set := make(map[string]struct{})
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		set[id] = struct{}{}
	}
	return set, rows.Err()
}

func (r *ClassRepository) BatchEnrollStudents(ctx context.Context, classID string, studentIDs []string) error {
	if len(studentIDs) == 0 {
		return nil
	}
	if err := RequirePool(r.pool); err != nil {
		return err
	}

	uniqueIDs := make([]string, 0, len(studentIDs))
	seen := make(map[string]struct{}, len(studentIDs))
	for _, sid := range studentIDs {
		if sid == "" {
			continue
		}
		if _, ok := seen[sid]; !ok {
			seen[sid] = struct{}{}
			uniqueIDs = append(uniqueIDs, sid)
		}
	}
	if len(uniqueIDs) == 0 {
		return nil
	}

	enrIDs := make([]string, len(uniqueIDs))
	for i := range uniqueIDs {
		enrIDs[i] = auth.NewID("enr", 10)
	}

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(
		ctx,
		`INSERT INTO class_enrollments (id, class_id, student_user_id, enrolled_via_code)
		 SELECT id, $1, student_user_id, 'CSV_IMPORT'
		 FROM UNNEST($2::text[], $3::text[]) AS t(id, student_user_id)
		 ON CONFLICT (class_id, student_user_id) DO NOTHING`,
		classID, enrIDs, uniqueIDs,
	); err != nil {
		return err
	}

	if _, err := tx.Exec(
		ctx,
		`UPDATE role_profiles SET class_id = COALESCE(class_id, $1) WHERE user_id = ANY($2)`,
		classID, uniqueIDs,
	); err != nil {
		return err
	}

	return tx.Commit(ctx)
}

func (r *ClassRepository) InsertRosterAuditLog(
	ctx context.Context,
	schoolID, classID, actorUserID string,
	targetStudentID *string,
	action string,
	metadata map[string]any,
) {
	if r.pool == nil {
		return
	}
	rawMeta, _ := json.Marshal(metadata)
	_, _ = r.pool.Exec(
		ctx,
		`INSERT INTO class_roster_audit_logs (id, school_id, class_id, actor_user_id, target_student_id, action, metadata_json)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		auth.NewID("cra", 10), schoolID, classID, actorUserID, targetStudentID, action, string(rawMeta),
	)
}

type ClassStudentPreInvite struct {
	ID                  string  `json:"id"`
	SchoolID            string  `json:"schoolId"`
	ClassID             string  `json:"classId"`
	Email               string  `json:"email"`
	DisplayName         string  `json:"displayName"`
	CreatedBy           string  `json:"createdBy"`
	Status              string  `json:"status"`
	RedeemedByStudentID *string `json:"redeemedByStudentId,omitempty"`
	RedeemedAt          *string `json:"redeemedAt,omitempty"`
	CreatedAt           string  `json:"createdAt"`
	UpdatedAt           string  `json:"updatedAt"`
}

type PreInviteUpsertItem struct {
	Email       string
	DisplayName string
}

func (r *ClassRepository) UpsertClassPreInvites(
	ctx context.Context,
	schoolID, classID, createdBy string,
	items []PreInviteUpsertItem,
) ([]ClassStudentPreInvite, error) {
	if len(items) == 0 {
		return []ClassStudentPreInvite{}, nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	out := make([]ClassStudentPreInvite, 0, len(items))
	for _, item := range items {
		var (
			row        ClassStudentPreInvite
			redeemedAt *time.Time
			createdAt  time.Time
			updatedAt  time.Time
		)
		err := tx.QueryRow(
			ctx,
			`INSERT INTO class_student_pre_invites (id, school_id, class_id, email, display_name, created_by, status)
			 VALUES ($1, $2, $3, $4, $5, $6, 'pending')
			 ON CONFLICT (class_id, email) DO UPDATE
			 SET display_name = CASE WHEN EXCLUDED.display_name <> '' THEN EXCLUDED.display_name ELSE class_student_pre_invites.display_name END,
			     status = CASE WHEN class_student_pre_invites.status = 'revoked' THEN 'pending' ELSE class_student_pre_invites.status END,
			     updated_at = NOW()
			 RETURNING id, school_id, class_id, email, display_name, created_by, status, redeemed_by_student_id, redeemed_at, created_at, updated_at`,
			auth.NewID("cpi", 10), schoolID, classID, item.Email, item.DisplayName, createdBy,
		).Scan(
			&row.ID, &row.SchoolID, &row.ClassID, &row.Email, &row.DisplayName,
			&row.CreatedBy, &row.Status, &row.RedeemedByStudentID, &redeemedAt,
			&createdAt, &updatedAt,
		)
		if err != nil {
			return nil, err
		}
		if redeemedAt != nil {
			s := FormatISO(*redeemedAt)
			row.RedeemedAt = &s
		}
		row.CreatedAt = FormatISO(createdAt)
		row.UpdatedAt = FormatISO(updatedAt)
		out = append(out, row)
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return out, nil
}

func (r *ClassRepository) ListClassPreInvites(ctx context.Context, classID string) ([]ClassStudentPreInvite, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, school_id, class_id, email, display_name, created_by, status, redeemed_by_student_id, redeemed_at, created_at, updated_at
		 FROM class_student_pre_invites
		 WHERE class_id = $1 AND status = 'pending'
		 ORDER BY created_at DESC`,
		classID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]ClassStudentPreInvite, 0)
	for rows.Next() {
		var (
			row        ClassStudentPreInvite
			redeemedAt *time.Time
			createdAt  time.Time
			updatedAt  time.Time
		)
		if err := rows.Scan(
			&row.ID, &row.SchoolID, &row.ClassID, &row.Email, &row.DisplayName,
			&row.CreatedBy, &row.Status, &row.RedeemedByStudentID, &redeemedAt,
			&createdAt, &updatedAt,
		); err != nil {
			return nil, err
		}
		if redeemedAt != nil {
			s := FormatISO(*redeemedAt)
			row.RedeemedAt = &s
		}
		row.CreatedAt = FormatISO(createdAt)
		row.UpdatedAt = FormatISO(updatedAt)
		out = append(out, row)
	}
	return out, rows.Err()
}

func (r *ClassRepository) RevokeClassPreInvite(ctx context.Context, classID, preInviteID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE class_student_pre_invites
		 SET status = 'revoked', updated_at = NOW()
		 WHERE id = $1 AND class_id = $2 AND status = 'pending'`,
		preInviteID, classID,
	)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// RedeemPreInvitesForStudent idempotently enrolls a newly registered student into all classes
// that have pending pre-invites matching their email and marks those pre-invites as redeemed.
func (r *ClassRepository) RedeemPreInvitesForStudent(ctx context.Context, studentUserID, lowerEmail string) ([]string, error) {
	if r.pool == nil || studentUserID == "" || lowerEmail == "" {
		return nil, nil
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	rows, err := tx.Query(
		ctx,
		`SELECT id, class_id
		 FROM class_student_pre_invites
		 WHERE LOWER(email) = $1 AND status = 'pending'
		 ORDER BY created_at ASC
		 FOR UPDATE`,
		lowerEmail,
	)
	if err != nil {
		return nil, err
	}
	type pendingItem struct {
		id      string
		classID string
	}
	var pending []pendingItem
	for rows.Next() {
		var p pendingItem
		if scanErr := rows.Scan(&p.id, &p.classID); scanErr != nil {
			rows.Close()
			return nil, scanErr
		}
		pending = append(pending, p)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	if len(pending) == 0 {
		return nil, tx.Commit(ctx)
	}

	enrolledClassIDs := make([]string, 0, len(pending))
	for _, p := range pending {
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO class_enrollments (id, class_id, student_user_id, enrolled_via_code)
			 VALUES ($1, $2, $3, 'PRE_INVITE')
			 ON CONFLICT (class_id, student_user_id) DO NOTHING`,
			auth.NewID("enr", 10), p.classID, studentUserID,
		); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE class_student_pre_invites
			 SET status = 'redeemed',
			     redeemed_by_student_id = $1,
			     redeemed_at = NOW(),
			     updated_at = NOW()
			 WHERE id = $2`,
			studentUserID, p.id,
		); err != nil {
			return nil, err
		}
		enrolledClassIDs = append(enrolledClassIDs, p.classID)
	}

	if len(enrolledClassIDs) > 0 {
		if _, err := tx.Exec(
			ctx,
			`UPDATE role_profiles SET class_id = COALESCE(class_id, $1) WHERE user_id = $2`,
			enrolledClassIDs[0], studentUserID,
		); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return enrolledClassIDs, nil
}

// ==================== Class Study Groups ====================

type ClassStudyGroup struct {
	ID          string   `json:"id"`
	SchoolID    string   `json:"schoolId"`
	ClassID     string   `json:"classId"`
	Name        string   `json:"name"`
	Tier        string   `json:"tier"`
	Description string   `json:"description"`
	StudentIDs  []string `json:"studentIds"`
	CreatedBy   string   `json:"createdBy"`
	CreatedAt   string   `json:"createdAt"`
	UpdatedAt   string   `json:"updatedAt"`
}

func scanClassStudyGroup(row pgx.Row) (*ClassStudyGroup, error) {
	var (
		g              ClassStudyGroup
		studentIDsJSON string
		ca, ua         time.Time
	)
	if err := row.Scan(
		&g.ID, &g.SchoolID, &g.ClassID, &g.Name, &g.Tier, &g.Description,
		&studentIDsJSON, &g.CreatedBy, &ca, &ua,
	); err != nil {
		return nil, err
	}
	g.StudentIDs = make([]string, 0)
	_ = json.Unmarshal([]byte(studentIDsJSON), &g.StudentIDs)
	if g.StudentIDs == nil {
		g.StudentIDs = make([]string, 0)
	}
	g.CreatedAt = FormatISO(ca)
	g.UpdatedAt = FormatISO(ua)
	return &g, nil
}

func (r *ClassRepository) ListClassStudyGroups(ctx context.Context, schoolID, classID string) ([]ClassStudyGroup, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, school_id, class_id, name, tier, description, student_ids_json, created_by, created_at, updated_at
		 FROM class_study_groups
		 WHERE school_id = $1 AND class_id = $2
		 ORDER BY
		   CASE tier
		     WHEN 'foundation' THEN 1
		     WHEN 'standard' THEN 2
		     WHEN 'challenge' THEN 3
		     ELSE 4
		   END ASC,
		   updated_at DESC`,
		schoolID, classID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]ClassStudyGroup, 0)
	for rows.Next() {
		g, err := scanClassStudyGroup(rows)
		if err == nil {
			out = append(out, *g)
		}
	}
	return out, rows.Err()
}

func (r *ClassRepository) ListStudyGroupsByIDs(ctx context.Context, classID string, groupIDs []string) ([]ClassStudyGroup, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if len(groupIDs) == 0 {
		return []ClassStudyGroup{}, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, school_id, class_id, name, tier, description, student_ids_json, created_by, created_at, updated_at
		 FROM class_study_groups
		 WHERE class_id = $1 AND id = ANY($2)`,
		classID, groupIDs,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]ClassStudyGroup, 0, len(groupIDs))
	for rows.Next() {
		g, err := scanClassStudyGroup(rows)
		if err == nil {
			out = append(out, *g)
		}
	}
	return out, rows.Err()
}

func (r *ClassRepository) GetClassStudyGroupByID(ctx context.Context, schoolID, classID, groupID string) (*ClassStudyGroup, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	g, err := scanClassStudyGroup(r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, class_id, name, tier, description, student_ids_json, created_by, created_at, updated_at
		 FROM class_study_groups
		 WHERE id = $1 AND school_id = $2 AND class_id = $3
		 LIMIT 1`,
		groupID, schoolID, classID,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return g, err
}

func (r *ClassRepository) CreateClassStudyGroup(ctx context.Context, schoolID, classID, name, tier, description string, studentIDs []string, createdBy string) (*ClassStudyGroup, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if studentIDs == nil {
		studentIDs = make([]string, 0)
	}
	b, _ := json.Marshal(studentIDs)
	id := auth.NewID("grp", 10)
	g, err := scanClassStudyGroup(r.pool.QueryRow(
		ctx,
		`INSERT INTO class_study_groups (
		   id, school_id, class_id, name, tier, description, student_ids_json, created_by, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
		 RETURNING id, school_id, class_id, name, tier, description, student_ids_json, created_by, created_at, updated_at`,
		id, schoolID, classID, name, tier, description, string(b), createdBy,
	))
	return g, err
}

func (r *ClassRepository) UpdateClassStudyGroup(ctx context.Context, schoolID, classID, groupID, name, tier, description string, studentIDs []string) (*ClassStudyGroup, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if studentIDs == nil {
		studentIDs = make([]string, 0)
	}
	b, _ := json.Marshal(studentIDs)
	g, err := scanClassStudyGroup(r.pool.QueryRow(
		ctx,
		`UPDATE class_study_groups
		 SET name = $1, tier = $2, description = $3, student_ids_json = $4, updated_at = NOW()
		 WHERE id = $5 AND school_id = $6 AND class_id = $7
		 RETURNING id, school_id, class_id, name, tier, description, student_ids_json, created_by, created_at, updated_at`,
		name, tier, description, string(b), groupID, schoolID, classID,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return g, err
}

func (r *ClassRepository) DeleteClassStudyGroup(ctx context.Context, schoolID, classID, groupID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(
		ctx,
		`DELETE FROM class_study_groups WHERE id = $1 AND school_id = $2 AND class_id = $3`,
		groupID, schoolID, classID,
	)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (r *ClassRepository) FindInvalidClassStudentIDs(ctx context.Context, classID string, studentIDs []string) ([]string, error) {
	if len(studentIDs) == 0 {
		return nil, nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT student_user_id FROM class_enrollments WHERE class_id = $1 AND student_user_id = ANY($2)`,
		classID, studentIDs,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	enrolled := make(map[string]struct{}, len(studentIDs))
	for rows.Next() {
		var sid string
		if rows.Scan(&sid) == nil {
			enrolled[sid] = struct{}{}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	invalid := make([]string, 0)
	for _, sid := range studentIDs {
		if _, ok := enrolled[sid]; !ok {
			invalid = append(invalid, sid)
		}
	}
	return invalid, nil
}

// ==================== Class Lifecycle & Collaborators ====================

func (r *ClassRepository) UpdateClass(
	ctx context.Context,
	schoolID, classID, stage string,
	gradeLevel int,
	className, classNameEn, subject, academicYear string,
) (*SchoolClassSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE grades_classes
		 SET stage = $1, grade_level = $2, class_name = $3, class_name_en = $4, subject = $5, academic_year = $6
		 WHERE id = $7 AND school_id = $8`,
		stage, gradeLevel, className, classNameEn, subject, academicYear, classID, schoolID,
	)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, nil
	}
	return r.GetClassSummaryByID(ctx, classID)
}

func (r *ClassRepository) ArchiveClass(ctx context.Context, schoolID, classID, archivedBy string) (*SchoolClassSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	tag, err := tx.Exec(
		ctx,
		`UPDATE grades_classes
		 SET archived_at = COALESCE(archived_at, NOW()),
		     archived_by = COALESCE(archived_by, $1)
		 WHERE id = $2 AND school_id = $3`,
		archivedBy, classID, schoolID,
	)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, nil
	}

	if _, err := tx.Exec(
		ctx,
		`UPDATE class_invite_codes SET is_active = 0 WHERE class_id = $1 AND is_active = 1`,
		classID,
	); err != nil {
		return nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return r.GetClassSummaryByID(ctx, classID)
}

func (r *ClassRepository) RestoreClass(ctx context.Context, schoolID, classID string) (*SchoolClassSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE grades_classes
		 SET archived_at = NULL, archived_by = NULL
		 WHERE id = $1 AND school_id = $2`,
		classID, schoolID,
	)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, nil
	}
	return r.GetClassSummaryByID(ctx, classID)
}

func (r *ClassRepository) PromoteClass(ctx context.Context, params PromoteClassRepoParams) (*PromoteClassRepoResult, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var sourceHomeroom string
	err = tx.QueryRow(
		ctx,
		`SELECT COALESCE(homeroom_teacher_id, '')
		 FROM grades_classes
		 WHERE id = $1 AND school_id = $2
		 FOR UPDATE`,
		params.SourceClassID, params.SchoolID,
	).Scan(&sourceHomeroom)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	homeroomID := sourceHomeroom
	if homeroomID == "" {
		homeroomID = params.ActorID
	}

	if _, err := tx.Exec(
		ctx,
		`INSERT INTO grades_classes (
		   id, school_id, stage, grade_level, class_name, class_name_en,
		   subject, academic_year, homeroom_teacher_id, promoted_from_class_id
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
		params.NewClassID, params.SchoolID, params.Stage, params.GradeLevel,
		params.ClassName, params.ClassNameEn, params.Subject, params.AcademicYear,
		homeroomID, params.SourceClassID,
	); err != nil {
		return nil, err
	}

	if _, err := tx.Exec(
		ctx,
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by)
		 VALUES ($1, $2, $3, 'homeroom', $4, $5)
		 ON CONFLICT (class_id, teacher_user_id) DO NOTHING`,
		auth.NewID("ct", 10), params.NewClassID, homeroomID, params.Subject, params.ActorID,
	); err != nil {
		return nil, err
	}

	var inviteCreatedAt time.Time
	if err := tx.QueryRow(
		ctx,
		`INSERT INTO class_invite_codes (id, class_id, code, created_by, is_active)
		 VALUES ($1, $2, $3, $4, 1)
		 RETURNING created_at`,
		params.NewInviteID, params.NewClassID, params.NewInviteCode, params.ActorID,
	).Scan(&inviteCreatedAt); err != nil {
		return nil, err
	}

	// Copy active enrolled students from source class.
	stuRows, err := tx.Query(
		ctx,
		`SELECT ce.student_user_id
		 FROM class_enrollments ce
		 JOIN users u ON u.id = ce.student_user_id
		 WHERE ce.class_id = $1 AND u.status = 'active'`,
		params.SourceClassID,
	)
	if err != nil {
		return nil, err
	}
	studentIDs := make([]string, 0)
	for stuRows.Next() {
		var sid string
		if scanErr := stuRows.Scan(&sid); scanErr != nil {
			stuRows.Close()
			return nil, scanErr
		}
		studentIDs = append(studentIDs, sid)
	}
	if err := stuRows.Err(); err != nil {
		stuRows.Close()
		return nil, err
	}
	stuRows.Close()

	if len(studentIDs) > 0 {
		enrIDs := make([]string, len(studentIDs))
		for i := range studentIDs {
			enrIDs[i] = auth.NewID("enr", 10)
		}
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO class_enrollments (id, class_id, student_user_id, enrolled_via_code)
			 SELECT id, $1, student_user_id, 'PROMOTED'
			 FROM UNNEST($2::text[], $3::text[]) AS t(id, student_user_id)
			 ON CONFLICT (class_id, student_user_id) DO NOTHING`,
			params.NewClassID, enrIDs, studentIDs,
		); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE role_profiles SET class_id = $1 WHERE user_id = ANY($2)`,
			params.NewClassID, studentIDs,
		); err != nil {
			return nil, err
		}
	}

	copiedGroups := 0
	if params.CopyStudyGroups {
		grpRows, err := tx.Query(
			ctx,
			`SELECT name, tier, description, student_ids_json
			 FROM class_study_groups
			 WHERE school_id = $1 AND class_id = $2`,
			params.SchoolID, params.SourceClassID,
		)
		if err != nil {
			return nil, err
		}
		type groupClone struct {
			name, tier, desc, studentJSON string
		}
		toClone := make([]groupClone, 0)
		for grpRows.Next() {
			var g groupClone
			if scanErr := grpRows.Scan(&g.name, &g.tier, &g.desc, &g.studentJSON); scanErr != nil {
				grpRows.Close()
				return nil, scanErr
			}
			toClone = append(toClone, g)
		}
		if err := grpRows.Err(); err != nil {
			grpRows.Close()
			return nil, err
		}
		grpRows.Close()

		for _, g := range toClone {
			if _, err := tx.Exec(
				ctx,
				`INSERT INTO class_study_groups (
				   id, school_id, class_id, name, tier, description, student_ids_json, created_by, created_at, updated_at
				 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())`,
				auth.NewID("grp", 10), params.SchoolID, params.NewClassID, g.name, g.tier, g.desc, g.studentJSON, params.ActorID,
			); err != nil {
				return nil, err
			}
			copiedGroups++
		}
	}

	sourceArchived := false
	if params.ArchiveSourceClass {
		if _, err := tx.Exec(
			ctx,
			`UPDATE grades_classes
			 SET archived_at = COALESCE(archived_at, NOW()),
			     archived_by = COALESCE(archived_by, $1)
			 WHERE id = $2 AND school_id = $3`,
			params.ActorID, params.SourceClassID, params.SchoolID,
		); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE class_invite_codes SET is_active = 0 WHERE class_id = $1 AND is_active = 1`,
			params.SourceClassID,
		); err != nil {
			return nil, err
		}
		sourceArchived = true
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return &PromoteClassRepoResult{
		NewClass: &SchoolClassSummary{
			ID:                  params.NewClassID,
			Stage:               params.Stage,
			GradeLevel:          params.GradeLevel,
			ClassName:           params.ClassName,
			ClassNameEn:         params.ClassNameEn,
			Subject:             params.Subject,
			AcademicYear:        params.AcademicYear,
			HomeroomTeacherID:   homeroomID,
			InviteCode:          params.NewInviteCode,
			StudentCount:        len(studentIDs),
			PromotedFromClassID: params.SourceClassID,
			MyRole:              "homeroom",
		},
		InviteCode: &ClassInviteCodeInfo{
			ID:        params.NewInviteID,
			ClassID:   params.NewClassID,
			Code:      params.NewInviteCode,
			IsActive:  true,
			UseCount:  0,
			CreatedAt: FormatISO(inviteCreatedAt),
		},
		CopiedStudents:    len(studentIDs),
		CopiedStudyGroups: copiedGroups,
		SourceArchived:    sourceArchived,
	}, nil
}

func (r *ClassRepository) ListClassTeachers(ctx context.Context, classID string) ([]ClassTeacherSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	teachersMap, err := r.listTeachersByClassIDs(ctx, []string{classID})
	if err != nil {
		return nil, err
	}
	teachers := teachersMap[classID]
	if teachers == nil {
		teachers = []ClassTeacherSummary{}
	}
	return teachers, nil
}

func (r *ClassRepository) FindTeacherByIDOrEmail(ctx context.Context, teacherUserID, lowerEmail string) (*MatchedTeacherRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var row MatchedTeacherRow
	var err error
	if teacherUserID != "" {
		err = r.pool.QueryRow(
			ctx,
			`SELECT id, school_id, email, display_name, display_name_en, role, status
			 FROM users
			 WHERE id = $1
			 LIMIT 1`,
			teacherUserID,
		).Scan(&row.ID, &row.SchoolID, &row.Email, &row.DisplayName, &row.DisplayNameEn, &row.Role, &row.Status)
	} else {
		err = r.pool.QueryRow(
			ctx,
			`SELECT id, school_id, email, display_name, display_name_en, role, status
			 FROM users
			 WHERE LOWER(email) = $1
			 LIMIT 1`,
			lowerEmail,
		).Scan(&row.ID, &row.SchoolID, &row.Email, &row.DisplayName, &row.DisplayNameEn, &row.Role, &row.Status)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

func (r *ClassRepository) AddClassTeacher(
	ctx context.Context,
	classID, teacherUserID, role, subjectLabel, addedBy string,
) (*ClassTeacherSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		t         ClassTeacherSummary
		createdAt time.Time
	)
	err := r.pool.QueryRow(
		ctx,
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by)
		 VALUES ($1, $2, $3, $4, $5, $6)
		 ON CONFLICT (class_id, teacher_user_id) DO UPDATE
		 SET role = EXCLUDED.role,
		     subject_label = EXCLUDED.subject_label,
		     added_by = EXCLUDED.added_by
		 RETURNING id, class_id, teacher_user_id, role, COALESCE(subject_label, ''), COALESCE(added_by, ''), created_at`,
		auth.NewID("ct", 10), classID, teacherUserID, role, subjectLabel, addedBy,
	).Scan(&t.ID, &t.ClassID, &t.TeacherUserID, &t.Role, &t.SubjectLabel, &t.AddedBy, &createdAt)
	if err != nil {
		return nil, err
	}
	t.CreatedAt = FormatISO(createdAt)

	if err := r.pool.QueryRow(
		ctx,
		`SELECT display_name, display_name_en, email FROM users WHERE id = $1 LIMIT 1`,
		teacherUserID,
	).Scan(&t.DisplayName, &t.DisplayNameEn, &t.Email); err != nil {
		return nil, err
	}
	return &t, nil
}

func (r *ClassRepository) RemoveClassTeacher(ctx context.Context, classID, teacherUserID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(
		ctx,
		`DELETE FROM class_teachers
		 WHERE class_id = $1 AND teacher_user_id = $2 AND role <> 'homeroom'`,
		classID, teacherUserID,
	)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (r *ClassRepository) ListClassStudentsForExport(ctx context.Context, classID string) ([]ClassStudentExportRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT ce.student_user_id, u.display_name, u.display_name_en, u.email, ce.created_at,
		        (SELECT COUNT(DISTINCT psl.parent_user_id) FROM parent_student_links psl WHERE psl.student_user_id = ce.student_user_id)
		 FROM class_enrollments ce
		 JOIN users u ON u.id = ce.student_user_id
		 WHERE ce.class_id = $1
		 ORDER BY u.display_name ASC`,
		classID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]ClassStudentExportRow, 0)
	for rows.Next() {
		var (
			row        ClassStudentExportRow
			enrolledAt time.Time
		)
		if err := rows.Scan(
			&row.StudentID, &row.DisplayName, &row.DisplayNameEn, &row.Email,
			&enrolledAt, &row.ParentLinkedCount,
		); err != nil {
			return nil, err
		}
		row.EnrolledAt = FormatISO(enrolledAt)
		out = append(out, row)
	}
	return out, rows.Err()
}

