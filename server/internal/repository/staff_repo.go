package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

var (
	ErrSchoolAlreadyInitialized  = errors.New("formal school already initialized")
	ErrSchoolCodeAlreadyExists   = errors.New("school code already exists")
	ErrStaffNotFound             = errors.New("staff member not found")
	ErrStaffAlreadyActive        = errors.New("staff member already active")
	ErrActivationTokenInvalid    = errors.New("teacher activation token invalid")
	ErrActivationTokenExpired    = errors.New("teacher activation token expired")
	ErrHandoverSuccessorRequired = errors.New("handover successor is required")
	ErrInvalidHandoverSuccessor  = errors.New("invalid handover successor")
	ErrLastActiveAdminProtected  = errors.New("cannot remove or deactivate the last active admin")
	ErrBatchEmailConflict        = errors.New("one or more emails already exist")
)

const schoolBootstrapAdvisoryLockKey int64 = 701948271

// SchoolRecord represents a persisted school tenant row.
type SchoolRecord struct {
	ID                    string     `json:"id"`
	Name                  string     `json:"name"`
	NameEn                string     `json:"nameEn"`
	Code                  string     `json:"code"`
	StageRange            string     `json:"stageRange"`
	Timezone              string     `json:"timezone"`
	DefaultLocale         string     `json:"defaultLocale"`
	IsDemo                bool       `json:"isDemo"`
	OnboardingCompletedAt *time.Time `json:"onboardingCompletedAt,omitempty"`
}

// StaffListFilter filters school staff queries strictly within a single school_id.
type StaffListFilter struct {
	Query  string
	Status string
	Role   string
	Limit  int
	Offset int
}

// StaffMemberSummary describes a teacher/admin record in the school staff directory.
type StaffMemberSummary struct {
	ID                     string   `json:"id"`
	SchoolID               string   `json:"schoolId"`
	Email                  string   `json:"email"`
	Phone                  string   `json:"phone,omitempty"`
	DisplayName            string   `json:"displayName"`
	DisplayNameEn          string   `json:"displayNameEn"`
	Role                   string   `json:"role"`
	Status                 string   `json:"status"`
	PreferredLocale        string   `json:"preferredLocale"`
	EmployeeNo             string   `json:"employeeNo,omitempty"`
	Subjects               []string `json:"subjects"`
	ClaimedAt              string   `json:"claimedAt,omitempty"`
	CreatedAt              string   `json:"createdAt"`
	HomeroomClassCount     int      `json:"homeroomClassCount"`
	CollaboratorClassCount int      `json:"collaboratorClassCount"`
	CourseCount            int      `json:"courseCount"`
	HasPendingInvite       bool     `json:"hasPendingInvite"`
	InviteExpiresAt        string   `json:"inviteExpiresAt,omitempty"`
}

// StaffProvisionRecord holds parameters for creating an unclaimed teacher with an activation token.
type StaffProvisionRecord struct {
	UserID          string
	ProfileID       string
	SchoolID        string
	Email           string
	Phone           string
	DisplayName     string
	DisplayNameEn   string
	PreferredLocale string
	EmployeeNo      string
	Subjects        []string
	TokenID         string
	TokenHash       string
	InvitedBy       string
	ExpiresAt       time.Time
}

// TeacherActivationTokenRow describes a looked-up activation token with user and school metadata.
type TeacherActivationTokenRow struct {
	ID            string
	SchoolID      string
	UserID        string
	SchoolName    string
	SchoolNameEn  string
	SchoolCode    string
	DisplayName   string
	DisplayNameEn string
	Email         string
	UserStatus    string
	ExpiresAt     time.Time
	UsedAt        *time.Time
	RevokedAt     *time.Time
}

// HandoverClassItem represents a class held by a departing teacher.
type HandoverClassItem struct {
	ClassID      string `json:"classId"`
	ClassName    string `json:"className"`
	ClassNameEn  string `json:"classNameEn"`
	AcademicYear string `json:"academicYear"`
	Role         string `json:"role"`
	SubjectLabel string `json:"subjectLabel,omitempty"`
}

// HandoverCourseItem represents a course taught by a departing teacher.
type HandoverCourseItem struct {
	CourseID  string `json:"courseId"`
	ClassID   string `json:"classId"`
	ClassName string `json:"className"`
	Code      string `json:"code"`
	NameZh    string `json:"nameZh"`
	NameEn    string `json:"nameEn"`
}

// TeacherHandoverPreview lists all active classes and courses that need handover before offboarding.
type TeacherHandoverPreview struct {
	Staff               StaffMemberSummary   `json:"staff"`
	HomeroomClasses     []HandoverClassItem  `json:"homeroomClasses"`
	CollaboratorClasses []HandoverClassItem  `json:"collaboratorClasses"`
	Courses             []HandoverCourseItem `json:"courses"`
	RequiresSuccessor   bool                 `json:"requiresSuccessor"`
}

// OffboardHandoverResult summarizes the atomic offboarding and handover transaction.
type OffboardHandoverResult struct {
	StaffID                    string `json:"staffId"`
	Status                     string `json:"status"`
	SuccessorID                string `json:"successorId,omitempty"`
	RevokedSessions            int64  `json:"revokedSessions"`
	TransferredHomeroomClasses int64  `json:"transferredHomeroomClasses"`
	TransferredCollaborations  int64  `json:"transferredCollaborations"`
	TransferredCourses         int64  `json:"transferredCourses"`
}

// StaffRepository handles PostgreSQL persistence for school onboarding, teacher invites,
// activation, role changes, and atomic offboarding with class/course handover.
type StaffRepository struct {
	pool *pgxpool.Pool
}

func NewStaffRepository(pool *pgxpool.Pool) *StaffRepository {
	return &StaffRepository{pool: pool}
}

func (r *StaffRepository) HasFormalSchool(ctx context.Context) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var exists bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS (SELECT 1 FROM schools WHERE NOT is_demo AND id <> $1)`,
		auth.DefaultSchoolID,
	).Scan(&exists)
	return exists, err
}

func (r *StaffRepository) GetSchoolByID(ctx context.Context, schoolID string) (*SchoolRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var rec SchoolRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, name, name_en, code, stage_range, timezone, default_locale, is_demo, onboarding_completed_at
		 FROM schools WHERE id = $1 LIMIT 1`,
		schoolID,
	).Scan(
		&rec.ID,
		&rec.Name,
		&rec.NameEn,
		&rec.Code,
		&rec.StageRange,
		&rec.Timezone,
		&rec.DefaultLocale,
		&rec.IsDemo,
		&rec.OnboardingCompletedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (r *StaffRepository) SchoolCodeExists(ctx context.Context, upperCode string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var exists bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS (SELECT 1 FROM schools WHERE UPPER(code) = $1)`,
		strings.ToUpper(strings.TrimSpace(upperCode)),
	).Scan(&exists)
	return exists, err
}

func (r *StaffRepository) EmailExists(ctx context.Context, lowerEmail string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var exists bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS (SELECT 1 FROM users WHERE LOWER(email) = $1)`,
		strings.ToLower(strings.TrimSpace(lowerEmail)),
	).Scan(&exists)
	return exists, err
}

// FindExistingEmails checks a batch of emails against users in a single query
// and returns a map of normalized (lowercased, trimmed) emails that already exist.
func (r *StaffRepository) FindExistingEmails(ctx context.Context, emails []string) (map[string]bool, error) {
	normalized := normalizeUniqueEmails(emails)
	existing := make(map[string]bool)
	if len(normalized) == 0 {
		return existing, nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT LOWER(email) FROM users WHERE LOWER(email) = ANY($1::text[])`,
		normalized,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var email string
		if err := rows.Scan(&email); err != nil {
			return nil, err
		}
		existing[strings.ToLower(strings.TrimSpace(email))] = true
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return existing, nil
}

func normalizeUniqueEmails(emails []string) []string {
	if len(emails) == 0 {
		return nil
	}
	out := make([]string, 0, len(emails))
	seen := make(map[string]struct{}, len(emails))
	for _, raw := range emails {
		e := strings.ToLower(strings.TrimSpace(raw))
		if e == "" {
			continue
		}
		if _, dup := seen[e]; dup {
			continue
		}
		seen[e] = struct{}{}
		out = append(out, e)
	}
	return out
}

func (r *StaffRepository) BootstrapSchoolWithAdmin(
	ctx context.Context,
	school SchoolRecord,
	adminUser auth.AuthUser,
	profileID string,
	cred auth.PasswordHashResult,
	now time.Time,
) (*SchoolRecord, *auth.AuthUser, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, nil, err
	}
	var createdSchool SchoolRecord
	var createdAdmin auth.AuthUser
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, schoolBootstrapAdvisoryLockKey); err != nil {
			return err
		}
		var hasFormal bool
		if err := tx.QueryRow(
			ctx,
			`SELECT EXISTS (SELECT 1 FROM schools WHERE NOT is_demo AND id <> $1)`,
			auth.DefaultSchoolID,
		).Scan(&hasFormal); err != nil {
			return err
		}
		if hasFormal {
			return ErrSchoolAlreadyInitialized
		}
		var codeExists bool
		if err := tx.QueryRow(
			ctx,
			`SELECT EXISTS (SELECT 1 FROM schools WHERE UPPER(code) = $1)`,
			strings.ToUpper(strings.TrimSpace(school.Code)),
		).Scan(&codeExists); err != nil {
			return err
		}
		if codeExists {
			return ErrSchoolCodeAlreadyExists
		}
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO schools (id, name, name_en, code, stage_range, timezone, default_locale, is_demo, onboarding_completed_at, created_at, updated_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, FALSE, $8, $8, $8)`,
			school.ID,
			school.Name,
			school.NameEn,
			school.Code,
			school.StageRange,
			school.Timezone,
			school.DefaultLocale,
			now,
		); err != nil {
			return err
		}
		if err := createUserWithCredentialsTx(ctx, tx, adminUser, profileID, cred); err != nil {
			return err
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE users SET status = 'active', claimed_at = $2, updated_at = $2 WHERE id = $1`,
			adminUser.ID,
			now,
		); err != nil {
			return err
		}
		completedAt := now
		createdSchool = school
		createdSchool.IsDemo = false
		createdSchool.OnboardingCompletedAt = &completedAt
		createdAdmin = adminUser
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	return &createdSchool, &createdAdmin, nil
}

func (r *StaffRepository) ListSchoolStaff(
	ctx context.Context,
	schoolID string,
	filter StaffListFilter,
) ([]StaffMemberSummary, int, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, 0, err
	}
	limit := filter.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := max(filter.Offset, 0)

	whereParts := []string{
		"u.school_id = $1",
		"u.role IN ('teacher', 'admin')",
	}
	args := []any{schoolID}
	argIdx := 2

	if status := strings.TrimSpace(filter.Status); status != "" && status != "all" {
		whereParts = append(whereParts, fmt.Sprintf("u.status = $%d", argIdx))
		args = append(args, status)
		argIdx++
	}
	if role := strings.TrimSpace(filter.Role); role != "" && role != "all" {
		whereParts = append(whereParts, fmt.Sprintf("u.role = $%d", argIdx))
		args = append(args, role)
		argIdx++
	}
	if q := strings.TrimSpace(filter.Query); q != "" {
		like := "%" + q + "%"
		whereParts = append(whereParts, fmt.Sprintf(
			"(u.display_name ILIKE $%d OR u.display_name_en ILIKE $%d OR u.email ILIKE $%d OR COALESCE(rp.employee_no, '') ILIKE $%d)",
			argIdx, argIdx, argIdx, argIdx,
		))
		args = append(args, like)
		argIdx++
	}

	whereClause := strings.Join(whereParts, " AND ")

	var total int
	countSQL := `SELECT COUNT(*)
		FROM users u
		LEFT JOIN role_profiles rp ON rp.user_id = u.id
		WHERE ` + whereClause
	if err := r.pool.QueryRow(ctx, countSQL, args...).Scan(&total); err != nil {
		return nil, 0, err
	}

	listSQL := fmt.Sprintf(`SELECT
			u.id,
			u.school_id,
			u.email,
			COALESCE(u.phone, ''),
			u.display_name,
			u.display_name_en,
			u.role,
			u.status,
			u.preferred_locale,
			COALESCE(rp.employee_no, ''),
			COALESCE(rp.subjects_json, '[]'),
			u.claimed_at,
			u.created_at,
			(SELECT COUNT(*) FROM grades_classes gc WHERE gc.school_id = u.school_id AND gc.homeroom_teacher_id = u.id AND gc.archived_at IS NULL) AS homeroom_count,
			(SELECT COUNT(*) FROM class_teachers ct JOIN grades_classes gc ON gc.id = ct.class_id WHERE gc.school_id = u.school_id AND ct.teacher_user_id = u.id AND gc.archived_at IS NULL) AS collab_count,
			(SELECT COUNT(*) FROM subjects_courses sc WHERE sc.school_id = u.school_id AND sc.teacher_user_id = u.id) AS course_count,
			(SELECT MAX(tat.expires_at) FROM teacher_activation_tokens tat WHERE tat.user_id = u.id AND tat.used_at IS NULL AND tat.revoked_at IS NULL AND tat.expires_at > NOW()) AS pending_invite_expires_at
		FROM users u
		LEFT JOIN role_profiles rp ON rp.user_id = u.id
		WHERE %s
		ORDER BY
			CASE u.status
				WHEN 'active' THEN 1
				WHEN 'unclaimed' THEN 2
				WHEN 'suspended' THEN 3
				ELSE 4
			END,
			CASE u.role WHEN 'admin' THEN 1 ELSE 2 END,
			u.created_at DESC
		LIMIT $%d OFFSET $%d`, whereClause, argIdx, argIdx+1)

	listArgs := append(append([]any{}, args...), limit, offset)
	rows, err := r.pool.Query(ctx, listSQL, listArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	items := make([]StaffMemberSummary, 0)
	for rows.Next() {
		item, err := scanStaffSummary(rows)
		if err != nil {
			return nil, 0, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

func (r *StaffRepository) GetStaffMemberByID(ctx context.Context, schoolID, staffID string) (*StaffMemberSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	row := r.pool.QueryRow(
		ctx,
		`SELECT
			u.id,
			u.school_id,
			u.email,
			COALESCE(u.phone, ''),
			u.display_name,
			u.display_name_en,
			u.role,
			u.status,
			u.preferred_locale,
			COALESCE(rp.employee_no, ''),
			COALESCE(rp.subjects_json, '[]'),
			u.claimed_at,
			u.created_at,
			(SELECT COUNT(*) FROM grades_classes gc WHERE gc.school_id = u.school_id AND gc.homeroom_teacher_id = u.id AND gc.archived_at IS NULL) AS homeroom_count,
			(SELECT COUNT(*) FROM class_teachers ct JOIN grades_classes gc ON gc.id = ct.class_id WHERE gc.school_id = u.school_id AND ct.teacher_user_id = u.id AND gc.archived_at IS NULL) AS collab_count,
			(SELECT COUNT(*) FROM subjects_courses sc WHERE sc.school_id = u.school_id AND sc.teacher_user_id = u.id) AS course_count,
			(SELECT MAX(tat.expires_at) FROM teacher_activation_tokens tat WHERE tat.user_id = u.id AND tat.used_at IS NULL AND tat.revoked_at IS NULL AND tat.expires_at > NOW()) AS pending_invite_expires_at
		FROM users u
		LEFT JOIN role_profiles rp ON rp.user_id = u.id
		WHERE u.school_id = $1 AND u.id = $2 AND u.role IN ('teacher', 'admin')
		LIMIT 1`,
		schoolID,
		staffID,
	)
	item, err := scanStaffSummary(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &item, nil
}

func (r *StaffRepository) ProvisionTeacherWithInvite(
	ctx context.Context,
	rec StaffProvisionRecord,
	now time.Time,
) (*StaffMemberSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		return r.ProvisionTeacherWithInviteTx(ctx, tx, rec, now)
	})
	if err != nil {
		return nil, err
	}
	return r.GetStaffMemberByID(ctx, rec.SchoolID, rec.UserID)
}

// ProvisionTeacherWithInviteTx 在外部给定的数据库事务内原子写入教师账号、档案与激活令牌。
func (r *StaffRepository) ProvisionTeacherWithInviteTx(
	ctx context.Context,
	tx pgx.Tx,
	rec StaffProvisionRecord,
	now time.Time,
) error {
	if tx == nil {
		return errors.New("database transaction is not initialized")
	}
	subjectsJSON, err := json.Marshal(nonNilStrings(rec.Subjects))
	if err != nil {
		subjectsJSON = []byte("[]")
	}
	var phonePtr *string
	if p := strings.TrimSpace(rec.Phone); p != "" {
		phonePtr = &p
	}
	var empNoPtr *string
	if e := strings.TrimSpace(rec.EmployeeNo); e != "" {
		empNoPtr = &e
	}
	var invitedByPtr *string
	if ib := strings.TrimSpace(rec.InvitedBy); ib != "" {
		invitedByPtr = &ib
	}

	if _, err := tx.Exec(
		ctx,
		`INSERT INTO users (id, school_id, email, phone, display_name, display_name_en, role, preferred_locale, status, created_at, updated_at)
		 VALUES ($1, $2, $3, $4, $5, $6, 'teacher', $7, 'unclaimed', $8, $8)`,
		rec.UserID,
		rec.SchoolID,
		rec.Email,
		phonePtr,
		rec.DisplayName,
		rec.DisplayNameEn,
		rec.PreferredLocale,
		now,
	); err != nil {
		return err
	}
	if _, err := tx.Exec(
		ctx,
		`INSERT INTO role_profiles (id, school_id, user_id, role, employee_no, subjects_json, created_at)
		 VALUES ($1, $2, $3, 'teacher', $4, $5, $6)`,
		rec.ProfileID,
		rec.SchoolID,
		rec.UserID,
		empNoPtr,
		string(subjectsJSON),
		now,
	); err != nil {
		return err
	}
	_, err = tx.Exec(
		ctx,
		`INSERT INTO teacher_activation_tokens (id, school_id, user_id, token_hash, invited_by, expires_at, created_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		rec.TokenID,
		rec.SchoolID,
		rec.UserID,
		rec.TokenHash,
		invitedByPtr,
		rec.ExpiresAt,
		now,
	)
	return err
}

// ProvisionTeachersBatchWithInvites inserts all teachers, their role profiles, and
// activation tokens atomically inside a single PostgreSQL transaction using UNNEST.
// Unlike ProvisionTeacherWithInvite, it does not perform post-commit GetStaffMemberByID lookups.
func (r *StaffRepository) ProvisionTeachersBatchWithInvites(
	ctx context.Context,
	recs []StaffProvisionRecord,
	now time.Time,
) error {
	if len(recs) == 0 {
		return nil
	}
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	return WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		return r.ProvisionTeachersBatchWithInvitesTx(ctx, tx, recs, now)
	})
}

// ProvisionTeachersBatchWithInvitesTx 在外部给定的数据库事务内使用 UNNEST 批量写入教师账号、档案与激活令牌。
func (r *StaffRepository) ProvisionTeachersBatchWithInvitesTx(
	ctx context.Context,
	tx pgx.Tx,
	recs []StaffProvisionRecord,
	now time.Time,
) error {
	if len(recs) == 0 {
		return nil
	}
	if tx == nil {
		return errors.New("database transaction is not initialized")
	}

	n := len(recs)
	userIDs := make([]string, n)
	profileIDs := make([]string, n)
	schoolIDs := make([]string, n)
	emails := make([]string, n)
	phones := make([]string, n)
	displayNames := make([]string, n)
	displayNamesEn := make([]string, n)
	preferredLocales := make([]string, n)
	employeeNos := make([]string, n)
	subjectsJSONs := make([]string, n)
	tokenIDs := make([]string, n)
	tokenHashes := make([]string, n)
	invitedBys := make([]string, n)
	expiresAts := make([]time.Time, n)

	for i, rec := range recs {
		subjectsJSON, err := json.Marshal(nonNilStrings(rec.Subjects))
		if err != nil {
			subjectsJSON = []byte("[]")
		}
		userIDs[i] = rec.UserID
		profileIDs[i] = rec.ProfileID
		schoolIDs[i] = rec.SchoolID
		emails[i] = rec.Email
		phones[i] = strings.TrimSpace(rec.Phone)
		displayNames[i] = rec.DisplayName
		displayNamesEn[i] = rec.DisplayNameEn
		preferredLocales[i] = rec.PreferredLocale
		employeeNos[i] = strings.TrimSpace(rec.EmployeeNo)
		subjectsJSONs[i] = string(subjectsJSON)
		tokenIDs[i] = rec.TokenID
		tokenHashes[i] = rec.TokenHash
		invitedBys[i] = strings.TrimSpace(rec.InvitedBy)
		expiresAts[i] = rec.ExpiresAt
	}

	if _, err := tx.Exec(
		ctx,
		`INSERT INTO users (id, school_id, email, phone, display_name, display_name_en, role, preferred_locale, status, created_at, updated_at)
		 SELECT t.id, t.school_id, t.email, NULLIF(t.phone, ''), t.display_name, t.display_name_en, 'teacher', t.preferred_locale, 'unclaimed', $8, $8
		 FROM UNNEST(
			$1::text[],
			$2::text[],
			$3::text[],
			$4::text[],
			$5::text[],
			$6::text[],
			$7::text[]
		 ) AS t(id, school_id, email, phone, display_name, display_name_en, preferred_locale)`,
		userIDs,
		schoolIDs,
		emails,
		phones,
		displayNames,
		displayNamesEn,
		preferredLocales,
		now,
	); err != nil {
		if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23505" {
			return fmt.Errorf("%w: %w", ErrBatchEmailConflict, err)
		}
		return err
	}

	if _, err := tx.Exec(
		ctx,
		`INSERT INTO role_profiles (id, school_id, user_id, role, employee_no, subjects_json, created_at)
		 SELECT t.id, t.school_id, t.user_id, 'teacher', NULLIF(t.employee_no, ''), t.subjects_json, $6
		 FROM UNNEST(
			$1::text[],
			$2::text[],
			$3::text[],
			$4::text[],
			$5::text[]
		 ) AS t(id, school_id, user_id, employee_no, subjects_json)`,
		profileIDs,
		schoolIDs,
		userIDs,
		employeeNos,
		subjectsJSONs,
		now,
	); err != nil {
		return err
	}

	if _, err := tx.Exec(
		ctx,
		`INSERT INTO teacher_activation_tokens (id, school_id, user_id, token_hash, invited_by, expires_at, created_at)
		 SELECT t.id, t.school_id, t.user_id, t.token_hash, NULLIF(t.invited_by, ''), t.expires_at, $7
		 FROM UNNEST(
			$1::text[],
			$2::text[],
			$3::text[],
			$4::text[],
			$5::text[],
			$6::timestamptz[]
		 ) AS t(id, school_id, user_id, token_hash, invited_by, expires_at)`,
		tokenIDs,
		schoolIDs,
		userIDs,
		tokenHashes,
		invitedBys,
		expiresAts,
		now,
	); err != nil {
		return err
	}
	return nil
}

func (r *StaffRepository) ReissueTeacherActivationToken(
	ctx context.Context,
	schoolID, staffID, invitedBy, tokenID, tokenHash string,
	expiresAt, now time.Time,
) (*StaffMemberSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var invitedByPtr *string
	if ib := strings.TrimSpace(invitedBy); ib != "" {
		invitedByPtr = &ib
	}
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		var status string
		err := tx.QueryRow(
			ctx,
			`SELECT status FROM users WHERE school_id = $1 AND id = $2 AND role IN ('teacher', 'admin') FOR UPDATE`,
			schoolID,
			staffID,
		).Scan(&status)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrStaffNotFound
		}
		if err != nil {
			return err
		}
		if status != "unclaimed" {
			return ErrStaffAlreadyActive
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE teacher_activation_tokens
			 SET revoked_at = $3
			 WHERE school_id = $1 AND user_id = $2 AND used_at IS NULL AND revoked_at IS NULL`,
			schoolID,
			staffID,
			now,
		); err != nil {
			return err
		}
		_, err = tx.Exec(
			ctx,
			`INSERT INTO teacher_activation_tokens (id, school_id, user_id, token_hash, invited_by, expires_at, created_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
			tokenID,
			schoolID,
			staffID,
			tokenHash,
			invitedByPtr,
			expiresAt,
			now,
		)
		return err
	})
	if err != nil {
		return nil, err
	}
	return r.GetStaffMemberByID(ctx, schoolID, staffID)
}

func (r *StaffRepository) RevokeTeacherActivationTokens(
	ctx context.Context,
	schoolID, staffID string,
	now time.Time,
) (int64, error) {
	if err := RequirePool(r.pool); err != nil {
		return 0, err
	}
	var exists bool
	if err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS (SELECT 1 FROM users WHERE school_id = $1 AND id = $2 AND role IN ('teacher', 'admin'))`,
		schoolID,
		staffID,
	).Scan(&exists); err != nil {
		return 0, err
	}
	if !exists {
		return 0, ErrStaffNotFound
	}
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE teacher_activation_tokens
		 SET revoked_at = $3
		 WHERE school_id = $1 AND user_id = $2 AND used_at IS NULL AND revoked_at IS NULL`,
		schoolID,
		staffID,
		now,
	)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func (r *StaffRepository) FindTeacherActivationToken(ctx context.Context, tokenHash string) (*TeacherActivationTokenRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var row TeacherActivationTokenRow
	err := r.pool.QueryRow(
		ctx,
		`SELECT
			t.id,
			t.school_id,
			t.user_id,
			s.name,
			s.name_en,
			s.code,
			u.display_name,
			u.display_name_en,
			u.email,
			u.status,
			t.expires_at,
			t.used_at,
			t.revoked_at
		FROM teacher_activation_tokens t
		JOIN users u ON u.id = t.user_id
		JOIN schools s ON s.id = t.school_id
		WHERE t.token_hash = $1
		LIMIT 1`,
		tokenHash,
	).Scan(
		&row.ID,
		&row.SchoolID,
		&row.UserID,
		&row.SchoolName,
		&row.SchoolNameEn,
		&row.SchoolCode,
		&row.DisplayName,
		&row.DisplayNameEn,
		&row.Email,
		&row.UserStatus,
		&row.ExpiresAt,
		&row.UsedAt,
		&row.RevokedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

func (r *StaffRepository) ActivateTeacherWithToken(
	ctx context.Context,
	tokenHash string,
	cred auth.PasswordHashResult,
	now time.Time,
) (*auth.AuthUser, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var activated auth.AuthUser
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		var (
			tokenID    string
			userID     string
			userStatus string
			expiresAt  time.Time
			usedAt     *time.Time
			revokedAt  *time.Time
		)
		err := tx.QueryRow(
			ctx,
			`SELECT t.id, t.user_id, u.status, t.expires_at, t.used_at, t.revoked_at
			 FROM teacher_activation_tokens t
			 JOIN users u ON u.id = t.user_id
			 WHERE t.token_hash = $1
			 FOR UPDATE OF t, u`,
			tokenHash,
		).Scan(&tokenID, &userID, &userStatus, &expiresAt, &usedAt, &revokedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrActivationTokenInvalid
		}
		if err != nil {
			return err
		}
		if usedAt != nil || revokedAt != nil || userStatus != "unclaimed" {
			return ErrActivationTokenInvalid
		}
		if !expiresAt.After(now) {
			return ErrActivationTokenExpired
		}

		if _, err := tx.Exec(
			ctx,
			`UPDATE teacher_activation_tokens SET used_at = $2 WHERE id = $1`,
			tokenID,
			now,
		); err != nil {
			return err
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE teacher_activation_tokens
			 SET revoked_at = $2
			 WHERE user_id = $1 AND id <> $3 AND used_at IS NULL AND revoked_at IS NULL`,
			userID,
			now,
			tokenID,
		); err != nil {
			return err
		}
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO user_credentials (user_id, password_hash, password_salt, iterations, updated_at)
			 VALUES ($1, $2, $3, $4, $5)
			 ON CONFLICT (user_id) DO UPDATE
			 SET password_hash = EXCLUDED.password_hash,
			     password_salt = EXCLUDED.password_salt,
			     iterations = EXCLUDED.iterations,
			     updated_at = EXCLUDED.updated_at`,
			userID,
			cred.Hash,
			cred.Salt,
			cred.Iterations,
			now,
		); err != nil {
			return err
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE users SET status = 'active', claimed_at = $2, updated_at = $2 WHERE id = $1`,
			userID,
			now,
		); err != nil {
			return err
		}
		return tx.QueryRow(
			ctx,
			`SELECT id, school_id, email, COALESCE(phone, ''), COALESCE(avatar_key, ''),
			        display_name, display_name_en, role, preferred_locale
			 FROM users WHERE id = $1`,
			userID,
		).Scan(
			&activated.ID,
			&activated.SchoolID,
			&activated.Email,
			&activated.Phone,
			&activated.AvatarKey,
			&activated.DisplayName,
			&activated.DisplayNameEn,
			&activated.Role,
			&activated.PreferredLocale,
		)
	})
	if err != nil {
		return nil, err
	}
	activated.IsDemo = auth.IsDemoUserID(activated.ID)
	return &activated, nil
}

func (r *StaffRepository) GetTeacherHandoverPreview(
	ctx context.Context,
	schoolID, staffID string,
) (*TeacherHandoverPreview, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	staff, err := r.GetStaffMemberByID(ctx, schoolID, staffID)
	if err != nil {
		return nil, err
	}
	if staff == nil {
		return nil, ErrStaffNotFound
	}

	preview := &TeacherHandoverPreview{
		Staff:               *staff,
		HomeroomClasses:     make([]HandoverClassItem, 0),
		CollaboratorClasses: make([]HandoverClassItem, 0),
		Courses:             make([]HandoverCourseItem, 0),
	}

	hrRows, err := r.pool.Query(
		ctx,
		`SELECT id, class_name, class_name_en, academic_year
		 FROM grades_classes
		 WHERE school_id = $1 AND homeroom_teacher_id = $2 AND archived_at IS NULL
		 ORDER BY grade_level ASC, class_name ASC`,
		schoolID,
		staffID,
	)
	if err != nil {
		return nil, err
	}
	defer hrRows.Close()
	for hrRows.Next() {
		var item HandoverClassItem
		item.Role = "homeroom"
		if err := hrRows.Scan(&item.ClassID, &item.ClassName, &item.ClassNameEn, &item.AcademicYear); err != nil {
			return nil, err
		}
		preview.HomeroomClasses = append(preview.HomeroomClasses, item)
	}
	if err := hrRows.Err(); err != nil {
		return nil, err
	}

	ctRows, err := r.pool.Query(
		ctx,
		`SELECT gc.id, gc.class_name, gc.class_name_en, gc.academic_year, ct.role, COALESCE(ct.subject_label, '')
		 FROM class_teachers ct
		 JOIN grades_classes gc ON gc.id = ct.class_id
		 WHERE gc.school_id = $1 AND ct.teacher_user_id = $2 AND gc.archived_at IS NULL
		 ORDER BY gc.grade_level ASC, gc.class_name ASC`,
		schoolID,
		staffID,
	)
	if err != nil {
		return nil, err
	}
	defer ctRows.Close()
	for ctRows.Next() {
		var item HandoverClassItem
		if err := ctRows.Scan(&item.ClassID, &item.ClassName, &item.ClassNameEn, &item.AcademicYear, &item.Role, &item.SubjectLabel); err != nil {
			return nil, err
		}
		preview.CollaboratorClasses = append(preview.CollaboratorClasses, item)
	}
	if err := ctRows.Err(); err != nil {
		return nil, err
	}

	crsRows, err := r.pool.Query(
		ctx,
		`SELECT sc.id, sc.class_id, COALESCE(gc.class_name, ''), sc.code, sc.name_zh, sc.name_en
		 FROM subjects_courses sc
		 LEFT JOIN grades_classes gc ON gc.id = sc.class_id
		 WHERE sc.school_id = $1 AND sc.teacher_user_id = $2
		 ORDER BY sc.created_at ASC`,
		schoolID,
		staffID,
	)
	if err != nil {
		return nil, err
	}
	defer crsRows.Close()
	for crsRows.Next() {
		var item HandoverCourseItem
		if err := crsRows.Scan(&item.CourseID, &item.ClassID, &item.ClassName, &item.Code, &item.NameZh, &item.NameEn); err != nil {
			return nil, err
		}
		preview.Courses = append(preview.Courses, item)
	}
	if err := crsRows.Err(); err != nil {
		return nil, err
	}

	preview.RequiresSuccessor = len(preview.Courses) > 0 || len(preview.HomeroomClasses) > 0
	return preview, nil
}

func (r *StaffRepository) OffboardTeacherWithHandover(
	ctx context.Context,
	schoolID, staffID, targetStatus, successorID, actorID string,
	now time.Time,
) (*OffboardHandoverResult, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	result := &OffboardHandoverResult{
		StaffID:     staffID,
		Status:      targetStatus,
		SuccessorID: strings.TrimSpace(successorID),
	}
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		var (
			currentRole   string
			currentStatus string
		)
		err := tx.QueryRow(
			ctx,
			`SELECT role, status FROM users WHERE school_id = $1 AND id = $2 AND role IN ('teacher', 'admin') FOR UPDATE`,
			schoolID,
			staffID,
		).Scan(&currentRole, &currentStatus)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrStaffNotFound
		}
		if err != nil {
			return err
		}

		// Protect the last active administrator in this school.
		if currentRole == "admin" && currentStatus == "active" {
			var activeAdmins int
			if err := tx.QueryRow(
				ctx,
				`SELECT COUNT(*) FROM users WHERE school_id = $1 AND role = 'admin' AND status = 'active'`,
				schoolID,
			).Scan(&activeAdmins); err != nil {
				return err
			}
			if activeAdmins <= 1 {
				return ErrLastActiveAdminProtected
			}
		}

		var courseCount, homeroomCount int
		if err := tx.QueryRow(
			ctx,
			`SELECT COUNT(*) FROM subjects_courses WHERE school_id = $1 AND teacher_user_id = $2`,
			schoolID,
			staffID,
		).Scan(&courseCount); err != nil {
			return err
		}
		if err := tx.QueryRow(
			ctx,
			`SELECT COUNT(*) FROM grades_classes WHERE school_id = $1 AND homeroom_teacher_id = $2 AND archived_at IS NULL`,
			schoolID,
			staffID,
		).Scan(&homeroomCount); err != nil {
			return err
		}

		trimmedSuccessor := strings.TrimSpace(successorID)
		if (courseCount > 0 || homeroomCount > 0) && trimmedSuccessor == "" {
			return ErrHandoverSuccessorRequired
		}

		if trimmedSuccessor != "" {
			if trimmedSuccessor == staffID {
				return ErrInvalidHandoverSuccessor
			}
			var successorOK bool
			if err := tx.QueryRow(
				ctx,
				`SELECT EXISTS (
					SELECT 1 FROM users
					WHERE school_id = $1 AND id = $2 AND role IN ('teacher', 'admin') AND status = 'active'
				)`,
				schoolID,
				trimmedSuccessor,
			).Scan(&successorOK); err != nil {
				return err
			}
			if !successorOK {
				return ErrInvalidHandoverSuccessor
			}

			// Transfer courses atomically.
			crsTag, err := tx.Exec(
				ctx,
				`UPDATE subjects_courses
				 SET teacher_user_id = $3
				 WHERE school_id = $1 AND teacher_user_id = $2`,
				schoolID,
				staffID,
				trimmedSuccessor,
			)
			if err != nil {
				return err
			}
			result.TransferredCourses = crsTag.RowsAffected()

			// Transfer homeroom classes atomically.
			hrTag, err := tx.Exec(
				ctx,
				`UPDATE grades_classes
				 SET homeroom_teacher_id = $3
				 WHERE school_id = $1 AND homeroom_teacher_id = $2`,
				schoolID,
				staffID,
				trimmedSuccessor,
			)
			if err != nil {
				return err
			}
			result.TransferredHomeroomClasses = hrTag.RowsAffected()

			// Transfer class_teachers collaborations atomically (preserving homeroom precedence).
			type collabRow struct {
				classID      string
				role         string
				subjectLabel string
			}
			ctRows, err := tx.Query(
				ctx,
				`SELECT ct.class_id, ct.role, COALESCE(ct.subject_label, '')
				 FROM class_teachers ct
				 JOIN grades_classes gc ON gc.id = ct.class_id
				 WHERE gc.school_id = $1 AND ct.teacher_user_id = $2`,
				schoolID,
				staffID,
			)
			if err != nil {
				return err
			}
			var collabs []collabRow
			for ctRows.Next() {
				var c collabRow
				if err := ctRows.Scan(&c.classID, &c.role, &c.subjectLabel); err != nil {
					ctRows.Close()
					return err
				}
				collabs = append(collabs, c)
			}
			ctRows.Close()
			if err := ctRows.Err(); err != nil {
				return err
			}

			var addedByPtr *string
			if ab := strings.TrimSpace(actorID); ab != "" {
				addedByPtr = &ab
			}
			for _, c := range collabs {
				newID := auth.NewID("ct", 12)
				if _, err := tx.Exec(
					ctx,
					`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by, created_at)
					 VALUES ($1, $2, $3, $4, $5, $6, $7)
					 ON CONFLICT (class_id, teacher_user_id) DO UPDATE
					 SET role = CASE
					       WHEN class_teachers.role = 'homeroom' OR EXCLUDED.role = 'homeroom' THEN 'homeroom'
					       ELSE class_teachers.role
					     END`,
					newID,
					c.classID,
					trimmedSuccessor,
					c.role,
					c.subjectLabel,
					addedByPtr,
					now,
				); err != nil {
					return err
				}
			}
			delTag, err := tx.Exec(
				ctx,
				`DELETE FROM class_teachers ct
				 USING grades_classes gc
				 WHERE ct.class_id = gc.id AND gc.school_id = $1 AND ct.teacher_user_id = $2`,
				schoolID,
				staffID,
			)
			if err != nil {
				return err
			}
			result.TransferredCollaborations = delTag.RowsAffected()
		}

		// Soft-deactivate user status (never physical delete).
		if _, err := tx.Exec(
			ctx,
			`UPDATE users SET status = $3, updated_at = $4 WHERE school_id = $1 AND id = $2`,
			schoolID,
			staffID,
			targetStatus,
			now,
		); err != nil {
			return err
		}

		// Revoke all active sessions immediately.
		sessTag, err := tx.Exec(
			ctx,
			`UPDATE user_sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL`,
			staffID,
			now,
		)
		if err != nil {
			return err
		}
		result.RevokedSessions = sessTag.RowsAffected()

		// Revoke any pending unused activation tokens.
		_, err = tx.Exec(
			ctx,
			`UPDATE teacher_activation_tokens
			 SET revoked_at = $3
			 WHERE school_id = $1 AND user_id = $2 AND used_at IS NULL AND revoked_at IS NULL`,
			schoolID,
			staffID,
			now,
		)
		return err
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func (r *StaffRepository) UpdateStaffRole(
	ctx context.Context,
	schoolID, staffID, newRole string,
	now time.Time,
) (string, *StaffMemberSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return "", nil, err
	}
	var oldRole string
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		var status string
		err := tx.QueryRow(
			ctx,
			`SELECT role, status FROM users WHERE school_id = $1 AND id = $2 AND role IN ('teacher', 'admin') FOR UPDATE`,
			schoolID,
			staffID,
		).Scan(&oldRole, &status)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrStaffNotFound
		}
		if err != nil {
			return err
		}
		if oldRole == newRole {
			return nil
		}
		if oldRole == "admin" && newRole != "admin" && status == "active" {
			var activeAdmins int
			if err := tx.QueryRow(
				ctx,
				`SELECT COUNT(*) FROM users WHERE school_id = $1 AND role = 'admin' AND status = 'active'`,
				schoolID,
			).Scan(&activeAdmins); err != nil {
				return err
			}
			if activeAdmins <= 1 {
				return ErrLastActiveAdminProtected
			}
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE users SET role = $3, updated_at = $4 WHERE school_id = $1 AND id = $2`,
			schoolID,
			staffID,
			newRole,
			now,
		); err != nil {
			return err
		}
		_, err = tx.Exec(
			ctx,
			`UPDATE role_profiles SET role = $2 WHERE user_id = $1`,
			staffID,
			newRole,
		)
		return err
	})
	if err != nil {
		return "", nil, err
	}
	updated, err := r.GetStaffMemberByID(ctx, schoolID, staffID)
	if err != nil {
		return "", nil, err
	}
	return oldRole, updated, nil
}

func scanStaffSummary(s rowScanner) (StaffMemberSummary, error) {
	var (
		item            StaffMemberSummary
		subjectsRaw     string
		claimedAt       *time.Time
		createdAt       time.Time
		inviteExpiresAt *time.Time
	)
	if err := s.Scan(
		&item.ID,
		&item.SchoolID,
		&item.Email,
		&item.Phone,
		&item.DisplayName,
		&item.DisplayNameEn,
		&item.Role,
		&item.Status,
		&item.PreferredLocale,
		&item.EmployeeNo,
		&subjectsRaw,
		&claimedAt,
		&createdAt,
		&item.HomeroomClassCount,
		&item.CollaboratorClassCount,
		&item.CourseCount,
		&inviteExpiresAt,
	); err != nil {
		return StaffMemberSummary{}, err
	}
	var subjects []string
	if strings.TrimSpace(subjectsRaw) != "" {
		_ = json.Unmarshal([]byte(subjectsRaw), &subjects)
	}
	item.Subjects = nonNilStrings(subjects)
	item.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	if claimedAt != nil {
		item.ClaimedAt = claimedAt.UTC().Format(time.RFC3339)
	}
	if inviteExpiresAt != nil {
		item.HasPendingInvite = true
		item.InviteExpiresAt = inviteExpiresAt.UTC().Format(time.RFC3339)
	}
	return item, nil
}

func nonNilStrings(in []string) []string {
	if len(in) == 0 {
		return []string{}
	}
	out := make([]string, 0, len(in))
	for _, s := range in {
		if trimmed := strings.TrimSpace(s); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
