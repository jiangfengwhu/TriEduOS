package repository

import (
	"context"
	"crypto/md5"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// AuthRepository handles PostgreSQL persistence for users, credentials, sessions,
// password reset tokens, and parent-student links.
type AuthRepository struct {
	pool *pgxpool.Pool
}

func NewAuthRepository(pool *pgxpool.Pool) *AuthRepository {
	return &AuthRepository{pool: pool}
}

type UserWithCredentials struct {
	User         auth.AuthUser
	Status       string
	PasswordHash string
	PasswordSalt string
	Iterations   int
}

type SessionRow struct {
	ID               string
	TokenHash        string
	DeviceType       string
	BrowserName      string
	OSName           string
	ClientIP         string
	UserAgentSummary string
	LastActiveAt     *time.Time
	CreatedAt        time.Time
	ExpiresAt        time.Time
}

type UserIdentityRow struct {
	ID              string
	UserID          string
	Provider        string
	ProviderSubject string
	Email           string
	EmailVerified   bool
	DisplayName     string
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

type VaultSessionRow struct {
	User         auth.AuthUser
	UserStatus   string
	SchoolName   string
	SchoolNameEn string
	TokenHash    string
	ExpiresAt    time.Time
	RevokedAt    *time.Time
}

type PasswordResetRow struct {
	ID        string
	UserID    string
	ExpiresAt time.Time
	UsedAt    *time.Time
}

type ParentLinkCodeInfo struct {
	ID            string `json:"id"`
	StudentUserID string `json:"studentUserId"`
	Code          string `json:"code"`
	IsUsed        bool   `json:"isUsed"`
	MaxUses       int    `json:"maxUses"`
	UseCount      int    `json:"useCount"`
	RemainingUses int    `json:"remainingUses"`
	ExpiresAt     string `json:"expiresAt"`
	CreatedAt     string `json:"createdAt"`
}

type LinkedChildSummary struct {
	StudentID            string  `json:"studentId"`
	DisplayName          string  `json:"displayName"`
	DisplayNameEn        string  `json:"displayNameEn"`
	Relationship         string  `json:"relationship"`
	ClassName            string  `json:"className"`
	ClassNameEn          string  `json:"classNameEn"`
	AttendanceRate       float64 `json:"attendanceRate"`
	AverageScore         int     `json:"averageScore"`
	CompletedAssignments int     `json:"completedAssignments"`
	TotalAssignments     int     `json:"totalAssignments"`
}

func (r *AuthRepository) EnsureDefaultSchool(ctx context.Context) (string, error) {
	if err := RequirePool(r.pool); err != nil {
		return "", err
	}
	var id string
	err := r.pool.QueryRow(
		ctx,
		`SELECT id FROM schools ORDER BY is_demo ASC, created_at ASC LIMIT 1`,
	).Scan(&id)
	if err == nil && id != "" {
		return id, nil
	}
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}

	_, err = r.pool.Exec(
		ctx,
		`INSERT INTO schools (id, name, name_en, code, stage_range, timezone, default_locale)
		 VALUES ($1, '星辰实验学校（小初高十二年一贯制）', 'Starlight Experimental K12 School', 'STARLIGHT-K12', 'k12', 'Asia/Shanghai', 'zh-CN')
		 ON CONFLICT (id) DO NOTHING`,
		auth.DefaultSchoolID,
	)
	if err != nil {
		return "", err
	}
	return auth.DefaultSchoolID, nil
}

func (r *AuthRepository) EmailExists(ctx context.Context, lowerEmail string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var id string
	err := r.pool.QueryRow(ctx, `SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1`, lowerEmail).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (r *AuthRepository) PhoneExists(ctx context.Context, normalizedPhone string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var id string
	err := r.pool.QueryRow(ctx, `SELECT id FROM users WHERE phone = $1 LIMIT 1`, normalizedPhone).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func createUserWithCredentialsTx(
	ctx context.Context,
	tx pgx.Tx,
	user auth.AuthUser,
	profileID string,
	cred auth.PasswordHashResult,
) error {
	var phonePtr *string
	if p := strings.TrimSpace(user.Phone); p != "" {
		phonePtr = &p
	}
	if _, err := tx.Exec(
		ctx,
		`INSERT INTO users (id, school_id, email, phone, display_name, display_name_en, role, preferred_locale)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		user.ID, user.SchoolID, user.Email, phonePtr, user.DisplayName, user.DisplayNameEn, user.Role, user.PreferredLocale,
	); err != nil {
		return err
	}

	if _, err := tx.Exec(
		ctx,
		`INSERT INTO role_profiles (id, school_id, user_id, role) VALUES ($1, $2, $3, $4)`,
		profileID, user.SchoolID, user.ID, user.Role,
	); err != nil {
		return err
	}

	_, err := tx.Exec(
		ctx,
		`INSERT INTO user_credentials (user_id, password_hash, password_salt, iterations)
		 VALUES ($1, $2, $3, $4)`,
		user.ID, cred.Hash, cred.Salt, cred.Iterations,
	)
	return err
}

// CreateUserWithCredentialsTx creates a user, role profile, and password credential
// inside a caller-managed transaction (e.g., SchoolSeatGuardService.WithSchoolSeatLockTx).
func (r *AuthRepository) CreateUserWithCredentialsTx(
	ctx context.Context,
	tx pgx.Tx,
	user auth.AuthUser,
	profileID string,
	cred auth.PasswordHashResult,
) error {
	if tx == nil {
		return r.CreateUserWithCredentials(ctx, user, profileID, cred)
	}
	return createUserWithCredentialsTx(ctx, tx, user, profileID, cred)
}

func (r *AuthRepository) CreateUserWithCredentials(
	ctx context.Context,
	user auth.AuthUser,
	profileID string,
	cred auth.PasswordHashResult,
) error {
	return WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		return createUserWithCredentialsTx(ctx, tx, user, profileID, cred)
	})
}

const (
	userAuthColumns = `id, school_id, email, COALESCE(phone, ''), COALESCE(avatar_key, ''),
		display_name, display_name_en, role, preferred_locale`

	userWithStatusColumns = `u.id, u.school_id, u.email, COALESCE(u.phone, ''), COALESCE(u.avatar_key, ''),
		u.display_name, u.display_name_en, u.role, u.preferred_locale, u.status`

	userWithCredentialsColumns = userWithStatusColumns + `, c.password_hash, c.password_salt, c.iterations`

	parentLinkCodeColumns = `id, student_user_id, code, is_used, max_uses, use_count, expires_at, created_at`

	sessionRowColumns = `id, token_hash,
		COALESCE(device_type, ''), COALESCE(browser_name, ''), COALESCE(os_name, ''),
		COALESCE(client_ip, ''), COALESCE(user_agent_summary, ''),
		last_active_at, created_at, expires_at`

	userIdentityColumns = `id, user_id, provider, provider_subject,
		COALESCE(email, ''), email_verified, COALESCE(display_name, ''),
		created_at, updated_at`
)

func scanAuthUser(s rowScanner) (auth.AuthUser, error) {
	var u auth.AuthUser
	if err := s.Scan(
		&u.ID, &u.SchoolID, &u.Email, &u.Phone, &u.AvatarKey,
		&u.DisplayName, &u.DisplayNameEn, &u.Role, &u.PreferredLocale,
	); err != nil {
		return auth.AuthUser{}, err
	}
	u.IsDemo = auth.IsDemoUserID(u.ID)
	return u, nil
}

func scanUserWithCredentials(s rowScanner) (UserWithCredentials, error) {
	var res UserWithCredentials
	if err := s.Scan(
		&res.User.ID,
		&res.User.SchoolID,
		&res.User.Email,
		&res.User.Phone,
		&res.User.AvatarKey,
		&res.User.DisplayName,
		&res.User.DisplayNameEn,
		&res.User.Role,
		&res.User.PreferredLocale,
		&res.Status,
		&res.PasswordHash,
		&res.PasswordSalt,
		&res.Iterations,
	); err != nil {
		return UserWithCredentials{}, err
	}
	res.User.IsDemo = auth.IsDemoUserID(res.User.ID)
	return res, nil
}

func scanParentLinkCodeInfo(s rowScanner) (ParentLinkCodeInfo, error) {
	var (
		item      ParentLinkCodeInfo
		isUsedInt int
		expiresAt time.Time
		createdAt time.Time
	)
	if err := s.Scan(
		&item.ID, &item.StudentUserID, &item.Code, &isUsedInt,
		&item.MaxUses, &item.UseCount, &expiresAt, &createdAt,
	); err != nil {
		return ParentLinkCodeInfo{}, err
	}
	item.IsUsed = isUsedInt == 1 || item.UseCount >= item.MaxUses
	item.RemainingUses = max(item.MaxUses-item.UseCount, 0)
	item.ExpiresAt = FormatISO(expiresAt)
	item.CreatedAt = FormatISO(createdAt)
	return item, nil
}

func scanSessionRow(s rowScanner) (SessionRow, error) {
	var row SessionRow
	if err := s.Scan(
		&row.ID, &row.TokenHash,
		&row.DeviceType, &row.BrowserName, &row.OSName,
		&row.ClientIP, &row.UserAgentSummary,
		&row.LastActiveAt, &row.CreatedAt, &row.ExpiresAt,
	); err != nil {
		return SessionRow{}, err
	}
	return row, nil
}

func scanUserIdentityRow(s rowScanner) (UserIdentityRow, error) {
	var row UserIdentityRow
	if err := s.Scan(
		&row.ID, &row.UserID, &row.Provider, &row.ProviderSubject,
		&row.Email, &row.EmailVerified, &row.DisplayName,
		&row.CreatedAt, &row.UpdatedAt,
	); err != nil {
		return UserIdentityRow{}, err
	}
	return row, nil
}

func (r *AuthRepository) FindUserWithCredentialsByPhone(ctx context.Context, normalizedPhone string) (*UserWithCredentials, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	res, err := scanUserWithCredentials(r.pool.QueryRow(
		ctx,
		`SELECT `+userWithCredentialsColumns+`
		 FROM users u
		 JOIN user_credentials c ON c.user_id = u.id
		 WHERE u.phone = $1
		 LIMIT 1`,
		normalizedPhone,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &res, nil
}

var (
	ErrStudentAlreadyClaimed   = errors.New("student account already claimed")
	ErrClaimVerificationFailed = errors.New("student claim verification failed")
	ErrClaimEmailAlreadyExists = errors.New("claim email already exists")
	ErrStudentNotInClass       = errors.New("student not in class")
)

type StudentClaimCodeRecord struct {
	ID             string
	SchoolID       string
	StudentUserID  string
	CodeHash       string
	CodeCiphertext string
	Status         string
	FailedAttempts int
	MaxAttempts    int
	ExpiresAt      time.Time
}

type StudentClaimCodeCreateItem struct {
	ID             string
	StudentUserID  string
	CodeHash       string
	CodeCiphertext string
	MaxAttempts    int
	ExpiresAt      time.Time
}

// ClaimUnclaimedStudentAccountWithCode verifies a student's one-time claim code inside a
// FOR UPDATE transaction, increments failed_attempts / auto-locks on mismatch (committing the counter),
// and atomically consumes the claim code + activates users.id on success.
func (r *AuthRepository) ClaimUnclaimedStudentAccountWithCode(
	ctx context.Context,
	userID, rawClaimCode, optionalEmail, preferredLocale string,
	cred auth.PasswordHashResult,
	now time.Time,
) (*auth.AuthUser, bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, false, err
	}
	var (
		claimed   *auth.AuthUser
		lockedNow bool
		claimErr  error
	)
	nowUTC := now.UTC()
	txErr := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		var status string
		err := tx.QueryRow(
			ctx,
			`SELECT status FROM users WHERE id = $1 FOR UPDATE`,
			userID,
		).Scan(&status)
		if errors.Is(err, pgx.ErrNoRows) {
			claimErr = ErrClaimVerificationFailed
			return nil
		}
		if err != nil {
			return err
		}
		if status != "unclaimed" {
			claimErr = ErrClaimVerificationFailed
			return nil
		}

		var (
			codeID         string
			codeHash       string
			failedAttempts int
			maxAttempts    int
			expiresAt      time.Time
		)
		err = tx.QueryRow(
			ctx,
			`SELECT id, code_hash, failed_attempts, max_attempts, expires_at
			 FROM student_claim_codes
			 WHERE student_user_id = $1 AND status = 'active'
			 ORDER BY created_at DESC
			 LIMIT 1
			 FOR UPDATE`,
			userID,
		).Scan(&codeID, &codeHash, &failedAttempts, &maxAttempts, &expiresAt)
		if errors.Is(err, pgx.ErrNoRows) {
			claimErr = ErrClaimVerificationFailed
			return nil
		}
		if err != nil {
			return err
		}

		if maxAttempts <= 0 {
			maxAttempts = 5
		}
		if !nowUTC.Before(expiresAt.UTC()) {
			if _, err := tx.Exec(
				ctx,
				`UPDATE student_claim_codes
				 SET status = 'revoked',
				     code_ciphertext = NULL,
				     revoked_at = $2,
				     updated_at = $2
				 WHERE id = $1`,
				codeID, nowUTC,
			); err != nil {
				return err
			}
			claimErr = ErrClaimVerificationFailed
			return nil
		}

		if !auth.VerifyStudentClaimCodeHash(rawClaimCode, codeHash) {
			nextFailed := failedAttempts + 1
			if nextFailed >= maxAttempts {
				if _, err := tx.Exec(
					ctx,
					`UPDATE student_claim_codes
					 SET failed_attempts = $2,
					     status = 'locked',
					     code_ciphertext = NULL,
					     updated_at = $3
					 WHERE id = $1`,
					codeID, nextFailed, nowUTC,
				); err != nil {
					return err
				}
				lockedNow = true
			} else {
				if _, err := tx.Exec(
					ctx,
					`UPDATE student_claim_codes
					 SET failed_attempts = $2,
					     updated_at = $3
					 WHERE id = $1`,
					codeID, nextFailed, nowUTC,
				); err != nil {
					return err
				}
			}
			claimErr = ErrClaimVerificationFailed
			return nil
		}

		trimmedEmail := strings.ToLower(strings.TrimSpace(optionalEmail))
		if trimmedEmail != "" {
			var emailTaken bool
			if err := tx.QueryRow(
				ctx,
				`SELECT EXISTS(SELECT 1 FROM users WHERE LOWER(email) = $1 AND id <> $2)`,
				trimmedEmail, userID,
			).Scan(&emailTaken); err != nil {
				return err
			}
			if emailTaken {
				claimErr = ErrClaimEmailAlreadyExists
				return nil
			}
		}

		if _, err := tx.Exec(
			ctx,
			`UPDATE student_claim_codes
			 SET status = 'used',
			     used_at = $2,
			     code_ciphertext = NULL,
			     updated_at = $2
			 WHERE id = $1`,
			codeID, nowUTC,
		); err != nil {
			return err
		}

		if trimmedEmail != "" {
			_, err = tx.Exec(
				ctx,
				`UPDATE users
				 SET status = 'active',
				     email = $2,
				     preferred_locale = $3,
				     claimed_at = $4,
				     updated_at = $4
				 WHERE id = $1`,
				userID, trimmedEmail, preferredLocale, nowUTC,
			)
		} else {
			_, err = tx.Exec(
				ctx,
				`UPDATE users
				 SET status = 'active',
				     preferred_locale = $2,
				     claimed_at = $3,
				     updated_at = $3
				 WHERE id = $1`,
				userID, preferredLocale, nowUTC,
			)
		}
		if err != nil {
			return err
		}

		if _, err := tx.Exec(
			ctx,
			`INSERT INTO user_credentials (user_id, password_hash, password_salt, iterations)
			 VALUES ($1, $2, $3, $4)
			 ON CONFLICT (user_id) DO UPDATE
			   SET password_hash = EXCLUDED.password_hash,
			       password_salt = EXCLUDED.password_salt,
			       iterations = EXCLUDED.iterations,
			       updated_at = NOW()`,
			userID, cred.Hash, cred.Salt, cred.Iterations,
		); err != nil {
			return err
		}

		u, err := scanAuthUser(tx.QueryRow(
			ctx,
			`SELECT `+userAuthColumns+`
			 FROM users WHERE id = $1`,
			userID,
		))
		if err != nil {
			return err
		}
		claimed = &u
		return nil
	})
	if txErr != nil {
		return nil, false, txErr
	}
	if claimErr != nil {
		return nil, lockedNow, claimErr
	}
	return claimed, false, nil
}

func (r *AuthRepository) ListActiveClaimCodesByStudents(
	ctx context.Context,
	studentUserIDs []string,
	now time.Time,
) (map[string]*StudentClaimCodeRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	result := make(map[string]*StudentClaimCodeRecord, len(studentUserIDs))
	if len(studentUserIDs) == 0 {
		return result, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, school_id, student_user_id, code_hash, COALESCE(code_ciphertext, ''),
		        status, failed_attempts, max_attempts, expires_at
		 FROM student_claim_codes
		 WHERE student_user_id = ANY($1::text[])
		   AND status = 'active'
		   AND expires_at > $2`,
		studentUserIDs, now.UTC(),
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var rec StudentClaimCodeRecord
		if err := rows.Scan(
			&rec.ID, &rec.SchoolID, &rec.StudentUserID, &rec.CodeHash, &rec.CodeCiphertext,
			&rec.Status, &rec.FailedAttempts, &rec.MaxAttempts, &rec.ExpiresAt,
		); err != nil {
			return nil, err
		}
		cp := rec
		result[rec.StudentUserID] = &cp
	}
	return result, rows.Err()
}

func (r *AuthRepository) BatchUpsertStudentClaimCodes(
	ctx context.Context,
	schoolID, createdBy string,
	items []StudentClaimCodeCreateItem,
	now time.Time,
) error {
	if len(items) == 0 {
		return nil
	}
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	nowUTC := now.UTC()
	return WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		studentIDs := make([]string, len(items))
		ids := make([]string, len(items))
		hashes := make([]string, len(items))
		ciphertexts := make([]*string, len(items))
		maxAttempts := make([]int32, len(items))
		expiresAt := make([]time.Time, len(items))

		for i, item := range items {
			studentIDs[i] = item.StudentUserID
			ids[i] = item.ID
			hashes[i] = item.CodeHash
			if strings.TrimSpace(item.CodeCiphertext) != "" {
				ct := strings.TrimSpace(item.CodeCiphertext)
				ciphertexts[i] = &ct
			}
			ma := item.MaxAttempts
			if ma <= 0 {
				ma = 5
			}
			maxAttempts[i] = int32(ma)
			expiresAt[i] = item.ExpiresAt.UTC()
		}

		if _, err := tx.Exec(
			ctx,
			`UPDATE student_claim_codes
			 SET status = 'revoked',
			     code_ciphertext = NULL,
			     revoked_at = $2,
			     updated_at = $2
			 WHERE student_user_id = ANY($1::text[])
			   AND status = 'active'`,
			studentIDs, nowUTC,
		); err != nil {
			return err
		}

		var createdByPtr *string
		if strings.TrimSpace(createdBy) != "" {
			cb := strings.TrimSpace(createdBy)
			createdByPtr = &cb
		}
		_, err := tx.Exec(
			ctx,
			`INSERT INTO student_claim_codes (
			   id, school_id, student_user_id, code_hash, code_ciphertext,
			   status, failed_attempts, max_attempts, expires_at, created_by, created_at, updated_at
			 )
			 SELECT id, $1, student_user_id, code_hash, code_ciphertext,
			        'active', 0, max_attempts, expires_at, $2, $3, $3
			 FROM UNNEST($4::text[], $5::text[], $6::text[], $7::text[], $8::int[], $9::timestamptz[])
			      AS t(id, student_user_id, code_hash, code_ciphertext, max_attempts, expires_at)`,
			schoolID, createdByPtr, nowUTC, ids, studentIDs, hashes, ciphertexts, maxAttempts, expiresAt,
		)
		return err
	})
}

func (r *AuthRepository) RotateStudentClaimCode(
	ctx context.Context,
	schoolID, classID, studentUserID, createdBy string,
	item StudentClaimCodeCreateItem,
	now time.Time,
) (*UnclaimedStudentRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	nowUTC := now.UTC()
	var target UnclaimedStudentRecord
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		err := tx.QueryRow(
			ctx,
			`SELECT u.id, u.school_id, u.email, u.display_name, u.display_name_en,
			        COALESCE(rp.student_no, ''), u.status
			 FROM class_enrollments ce
			 JOIN users u ON u.id = ce.student_user_id
			 LEFT JOIN role_profiles rp ON rp.user_id = u.id
			 WHERE ce.class_id = $1
			   AND u.id = $2
			   AND u.school_id = $3
			   AND u.role = 'student'
			 LIMIT 1
			 FOR UPDATE OF u`,
			classID, studentUserID, schoolID,
		).Scan(
			&target.UserID, &target.SchoolID, &target.Email,
			&target.DisplayName, &target.DisplayNameEn, &target.StudentNo, &target.Status,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrStudentNotInClass
		}
		if err != nil {
			return err
		}
		if target.Status != "unclaimed" {
			return ErrStudentAlreadyClaimed
		}

		if _, err := tx.Exec(
			ctx,
			`UPDATE student_claim_codes
			 SET status = 'revoked',
			     code_ciphertext = NULL,
			     revoked_at = $2,
			     updated_at = $2
			 WHERE student_user_id = $1
			   AND status = 'active'`,
			studentUserID, nowUTC,
		); err != nil {
			return err
		}

		var ciphertextPtr *string
		if strings.TrimSpace(item.CodeCiphertext) != "" {
			ct := strings.TrimSpace(item.CodeCiphertext)
			ciphertextPtr = &ct
		}
		var createdByPtr *string
		if strings.TrimSpace(createdBy) != "" {
			cb := strings.TrimSpace(createdBy)
			createdByPtr = &cb
		}
		maxAtt := item.MaxAttempts
		if maxAtt <= 0 {
			maxAtt = 5
		}
		_, err = tx.Exec(
			ctx,
			`INSERT INTO student_claim_codes (
			   id, school_id, student_user_id, code_hash, code_ciphertext,
			   status, failed_attempts, max_attempts, expires_at, created_by, created_at, updated_at
			 )
			 VALUES ($1, $2, $3, $4, $5, 'active', 0, $6, $7, $8, $9, $9)`,
			item.ID, schoolID, studentUserID, item.CodeHash, ciphertextPtr,
			maxAtt, item.ExpiresAt.UTC(), createdByPtr, nowUTC,
		)
		return err
	})
	if err != nil {
		return nil, err
	}
	return &target, nil
}

func (r *AuthRepository) ClaimUnclaimedStudentAccount(
	ctx context.Context,
	userID, optionalEmail, preferredLocale string,
	cred auth.PasswordHashResult,
	now time.Time,
) (*auth.AuthUser, error) {
	var claimed auth.AuthUser
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		var status string
		err := tx.QueryRow(
			ctx,
			`SELECT status FROM users WHERE id = $1 FOR UPDATE`,
			userID,
		).Scan(&status)
		if err != nil {
			return err
		}
		if status != "unclaimed" {
			return ErrStudentAlreadyClaimed
		}

		nowUTC := now.UTC()
		if strings.TrimSpace(optionalEmail) != "" {
			_, err = tx.Exec(
				ctx,
				`UPDATE users
				 SET status = 'active',
				     email = $2,
				     preferred_locale = $3,
				     claimed_at = $4,
				     updated_at = $4
				 WHERE id = $1`,
				userID, strings.ToLower(strings.TrimSpace(optionalEmail)), preferredLocale, nowUTC,
			)
		} else {
			_, err = tx.Exec(
				ctx,
				`UPDATE users
				 SET status = 'active',
				     preferred_locale = $2,
				     claimed_at = $3,
				     updated_at = $3
				 WHERE id = $1`,
				userID, preferredLocale, nowUTC,
			)
		}
		if err != nil {
			return err
		}

		if _, err := tx.Exec(
			ctx,
			`INSERT INTO user_credentials (user_id, password_hash, password_salt, iterations)
			 VALUES ($1, $2, $3, $4)
			 ON CONFLICT (user_id) DO UPDATE
			   SET password_hash = EXCLUDED.password_hash,
			       password_salt = EXCLUDED.password_salt,
			       iterations = EXCLUDED.iterations,
			       updated_at = NOW()`,
			userID, cred.Hash, cred.Salt, cred.Iterations,
		); err != nil {
			return err
		}

		u, err := scanAuthUser(tx.QueryRow(
			ctx,
			`SELECT `+userAuthColumns+`
			 FROM users WHERE id = $1`,
			userID,
		))
		if err != nil {
			return err
		}
		claimed = u
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &claimed, nil
}

// ClaimUnclaimedStudentByEmail atomically activates an unclaimed student placeholder account matching
// the given email when that student registers, preserving user.ID, class enrollments, and parent links.
// Returns (nil, nil) if no student account exists with that email, or ErrStudentAlreadyClaimed if active.
func (r *AuthRepository) ClaimUnclaimedStudentByEmail(
	ctx context.Context,
	lowerEmail, displayName, displayNameEn, preferredLocale string,
	cred auth.PasswordHashResult,
	now time.Time,
) (*auth.AuthUser, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var claimed *auth.AuthUser
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		var userID, status string
		err := tx.QueryRow(
			ctx,
			`SELECT id, status FROM users WHERE LOWER(email) = $1 AND role = 'student' LIMIT 1 FOR UPDATE`,
			strings.ToLower(strings.TrimSpace(lowerEmail)),
		).Scan(&userID, &status)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if status != "unclaimed" {
			return ErrStudentAlreadyClaimed
		}

		nowUTC := now.UTC()
		if _, err := tx.Exec(
			ctx,
			`UPDATE users
			 SET status = 'active',
			     display_name = CASE WHEN $2 <> '' THEN $2 ELSE display_name END,
			     display_name_en = CASE WHEN $3 <> '' THEN $3 ELSE display_name_en END,
			     preferred_locale = $4,
			     claimed_at = $5,
			     updated_at = $5
			 WHERE id = $1`,
			userID, strings.TrimSpace(displayName), strings.TrimSpace(displayNameEn), preferredLocale, nowUTC,
		); err != nil {
			return err
		}

		if _, err := tx.Exec(
			ctx,
			`INSERT INTO user_credentials (user_id, password_hash, password_salt, iterations)
			 VALUES ($1, $2, $3, $4)
			 ON CONFLICT (user_id) DO UPDATE
			   SET password_hash = EXCLUDED.password_hash,
			       password_salt = EXCLUDED.password_salt,
			       iterations = EXCLUDED.iterations,
			       updated_at = NOW()`,
			userID, cred.Hash, cred.Salt, cred.Iterations,
		); err != nil {
			return err
		}

		if _, err := tx.Exec(
			ctx,
			`UPDATE student_claim_codes
			 SET status = 'used',
			     used_at = $2,
			     code_ciphertext = NULL,
			     updated_at = $2
			 WHERE student_user_id = $1 AND status = 'active'`,
			userID, nowUTC,
		); err != nil {
			return err
		}

		u, err := scanAuthUser(tx.QueryRow(
			ctx,
			`SELECT `+userAuthColumns+`
			 FROM users WHERE id = $1`,
			userID,
		))
		if err != nil {
			return err
		}
		claimed = &u
		return nil
	})
	if err != nil {
		return nil, err
	}
	return claimed, nil
}

func (r *AuthRepository) FindUserWithCredentialsByEmail(ctx context.Context, lowerEmail string) (*UserWithCredentials, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	res, err := scanUserWithCredentials(r.pool.QueryRow(
		ctx,
		`SELECT `+userWithCredentialsColumns+`
		 FROM users u
		 JOIN user_credentials c ON c.user_id = u.id
		 WHERE LOWER(u.email) = $1
		 LIMIT 1`,
		lowerEmail,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &res, nil
}

// FindStudentWithCredentialsByStudentNoInClass looks up a student account and its password
// credentials by class invite code and student number within the same school.
func (r *AuthRepository) FindStudentWithCredentialsByStudentNoInClass(
	ctx context.Context,
	upperClassCode, studentNo string,
) (*UserWithCredentials, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	res, err := scanUserWithCredentials(r.pool.QueryRow(
		ctx,
		`SELECT `+userWithCredentialsColumns+`
		 FROM class_invite_codes ic
		 JOIN grades_classes gc ON gc.id = ic.class_id
		 JOIN class_enrollments ce ON ce.class_id = gc.id
		 JOIN users u ON u.id = ce.student_user_id
		 JOIN role_profiles rp ON rp.user_id = u.id
		 JOIN user_credentials c ON c.user_id = u.id
		 WHERE UPPER(ic.code) = UPPER($1)
		   AND gc.archived_at IS NULL
		   AND u.school_id = gc.school_id
		   AND u.role = 'student'
		   AND BTRIM(COALESCE(rp.student_no, '')) = BTRIM($2)
		 ORDER BY ic.is_active DESC, ic.created_at DESC
		 LIMIT 1`,
		strings.TrimSpace(upperClassCode),
		strings.TrimSpace(studentNo),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &res, nil
}

// FindStudentWithCredentialsByStudentNoInSchool looks up a student account and its password
// credentials by school code and student number.
func (r *AuthRepository) FindStudentWithCredentialsByStudentNoInSchool(
	ctx context.Context,
	upperSchoolCode, studentNo string,
) (*UserWithCredentials, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	res, err := scanUserWithCredentials(r.pool.QueryRow(
		ctx,
		`SELECT `+userWithCredentialsColumns+`
		 FROM schools sc
		 JOIN users u ON u.school_id = sc.id
		 JOIN role_profiles rp ON rp.user_id = u.id
		 JOIN user_credentials c ON c.user_id = u.id
		 WHERE UPPER(sc.code) = UPPER($1)
		   AND u.role = 'student'
		   AND BTRIM(COALESCE(rp.student_no, '')) = BTRIM($2)
		 LIMIT 1`,
		strings.TrimSpace(upperSchoolCode),
		strings.TrimSpace(studentNo),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &res, nil
}

// FindStudentsWithCredentialsByStudentNo returns up to `limit` active student accounts matching
// the given student number across schools so callers can detect cross-school ambiguity.
func (r *AuthRepository) FindStudentsWithCredentialsByStudentNo(
	ctx context.Context,
	studentNo string,
	limit int,
) ([]UserWithCredentials, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 2
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT `+userWithCredentialsColumns+`
		 FROM users u
		 JOIN role_profiles rp ON rp.user_id = u.id
		 JOIN user_credentials c ON c.user_id = u.id
		 WHERE u.role = 'student'
		   AND u.status = 'active'
		   AND BTRIM(COALESCE(rp.student_no, '')) = BTRIM($1)
		 LIMIT $2`,
		strings.TrimSpace(studentNo),
		limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	results := make([]UserWithCredentials, 0, limit)
	for rows.Next() {
		res, err := scanUserWithCredentials(rows)
		if err != nil {
			return nil, err
		}
		results = append(results, res)
	}
	return results, rows.Err()
}

func (r *AuthRepository) FindActiveUserByEmail(ctx context.Context, lowerEmail string) (*auth.AuthUser, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	u, err := scanAuthUser(r.pool.QueryRow(
		ctx,
		`SELECT `+userAuthColumns+`
		 FROM users
		 WHERE LOWER(email) = $1 AND status = 'active'
		 LIMIT 1`,
		lowerEmail,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (r *AuthRepository) FindUserByID(ctx context.Context, userID string) (*auth.AuthUser, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	u, err := scanAuthUser(r.pool.QueryRow(
		ctx,
		`SELECT `+userAuthColumns+`
		 FROM users WHERE id = $1 LIMIT 1`,
		userID,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (r *AuthRepository) FindActiveUserByID(ctx context.Context, userID string) (*auth.AuthUser, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	u, err := scanAuthUser(r.pool.QueryRow(
		ctx,
		`SELECT `+userAuthColumns+`
		 FROM users
		 WHERE id = $1 AND status = 'active'
		 LIMIT 1`,
		userID,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (r *AuthRepository) EnsureDemoUser(ctx context.Context, demoUser auth.AuthUser) (*auth.AuthUser, error) {
	existing, err := r.FindUserByID(ctx, demoUser.ID)
	if err != nil {
		return nil, err
	}
	if existing != nil {
		existing.IsDemo = true
		return existing, nil
	}

	schoolID, err := r.EnsureDefaultSchool(ctx)
	if err != nil {
		return nil, err
	}
	demoUser.SchoolID = schoolID

	_, err = r.pool.Exec(
		ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, preferred_locale)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)
		 ON CONFLICT (id) DO NOTHING`,
		demoUser.ID, schoolID, demoUser.Email, demoUser.DisplayName, demoUser.DisplayNameEn, demoUser.Role, demoUser.PreferredLocale,
	)
	if err != nil {
		return nil, err
	}
	_, err = r.pool.Exec(
		ctx,
		`INSERT INTO role_profiles (id, user_id, role)
		 VALUES ($1, $2, $3)
		 ON CONFLICT (user_id) DO NOTHING`,
		"prf_"+demoUser.ID, demoUser.ID, demoUser.Role,
	)
	if err != nil {
		return nil, err
	}
	demoUser.IsDemo = true
	return &demoUser, nil
}

func (r *AuthRepository) CreateSession(ctx context.Context, id, userID, tokenHash string, expiresAt time.Time) error {
	return r.CreateSessionWithMeta(ctx, id, userID, tokenHash, expiresAt, auth.SessionMetadata{}, time.Now().UTC())
}

func (r *AuthRepository) CreateSessionWithMeta(
	ctx context.Context,
	id, userID, tokenHash string,
	expiresAt time.Time,
	meta auth.SessionMetadata,
	now time.Time,
) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	nowUTC := now.UTC()
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO user_sessions (
		   id, user_id, token_hash, expires_at,
		   device_type, browser_name, os_name, client_ip, user_agent_summary, last_active_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
		id, userID, tokenHash, expiresAt.UTC(),
		strings.TrimSpace(meta.DeviceType),
		strings.TrimSpace(meta.BrowserName),
		strings.TrimSpace(meta.OSName),
		strings.TrimSpace(meta.ClientIP),
		strings.TrimSpace(meta.UserAgentSummary),
		nowUTC,
	)
	return err
}

func (r *AuthRepository) RevokeSessionByID(ctx context.Context, userID, sessionID string, now time.Time) (*SessionRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	s, err := scanSessionRow(r.pool.QueryRow(
		ctx,
		`UPDATE user_sessions
		 SET revoked_at = $1
		 WHERE id = $2
		   AND user_id = $3
		   AND revoked_at IS NULL
		 RETURNING `+sessionRowColumns,
		now.UTC(), sessionID, userID,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &s, nil
}

func (r *AuthRepository) RevokeSessionByHash(ctx context.Context, tokenHash string, now time.Time) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	_, err := r.pool.Exec(
		ctx,
		`UPDATE user_sessions SET revoked_at = $1 WHERE token_hash = $2`,
		now.UTC(), tokenHash,
	)
	return err
}

func (r *AuthRepository) RevokeUserSessions(ctx context.Context, userID, exceptTokenHash string, now time.Time) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	if exceptTokenHash != "" {
		_, err := r.pool.Exec(
			ctx,
			`UPDATE user_sessions SET revoked_at = $1
			 WHERE user_id = $2 AND revoked_at IS NULL AND token_hash != $3`,
			now.UTC(), userID, exceptTokenHash,
		)
		return err
	}
	_, err := r.pool.Exec(
		ctx,
		`UPDATE user_sessions SET revoked_at = $1
		 WHERE user_id = $2 AND revoked_at IS NULL`,
		now.UTC(), userID,
	)
	return err
}

func (r *AuthRepository) ListActiveSessions(ctx context.Context, userID string, now time.Time) ([]SessionRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT `+sessionRowColumns+`
		 FROM user_sessions
		 WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > $2
		 ORDER BY COALESCE(last_active_at, created_at) DESC, created_at DESC`,
		userID, now.UTC(),
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []SessionRow
	for rows.Next() {
		s, err := scanSessionRow(rows)
		if err != nil {
			return nil, err
		}
		result = append(result, s)
	}
	return result, rows.Err()
}

type SessionRefreshRecord struct {
	SessionID  string
	User       auth.AuthUser
	UserStatus string
	CreatedAt  time.Time
	ExpiresAt  time.Time
	RevokedAt  *time.Time
}

func (r *AuthRepository) FindSessionForRefresh(ctx context.Context, tokenHash string) (*SessionRefreshRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var rec SessionRefreshRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT s.id, s.created_at, s.expires_at, s.revoked_at, `+userWithStatusColumns+`
		 FROM user_sessions s
		 JOIN users u ON u.id = s.user_id
		 WHERE s.token_hash = $1
		 LIMIT 1`,
		tokenHash,
	).Scan(
		&rec.SessionID,
		&rec.CreatedAt,
		&rec.ExpiresAt,
		&rec.RevokedAt,
		&rec.User.ID,
		&rec.User.SchoolID,
		&rec.User.Email,
		&rec.User.Phone,
		&rec.User.AvatarKey,
		&rec.User.DisplayName,
		&rec.User.DisplayNameEn,
		&rec.User.Role,
		&rec.User.PreferredLocale,
		&rec.UserStatus,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	rec.User.IsDemo = auth.IsDemoUserID(rec.User.ID)
	return &rec, nil
}

func (r *AuthRepository) ExtendSessionExpiry(ctx context.Context, sessionID string, newExpiresAt, now time.Time) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	nowUTC := now.UTC()
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE user_sessions
		 SET expires_at = GREATEST(expires_at, $1),
		     last_active_at = $2
		 WHERE id = $3
		   AND revoked_at IS NULL
		   AND expires_at > $2`,
		newExpiresAt.UTC(), nowUTC, sessionID,
	)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (r *AuthRepository) ResolveVaultSessionsByHashes(ctx context.Context, tokenHashes []string) ([]VaultSessionRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if len(tokenHashes) == 0 {
		return nil, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT s.token_hash, s.expires_at, s.revoked_at,
		        `+userWithStatusColumns+`,
		        COALESCE(sc.name, ''), COALESCE(sc.name_en, '')
		 FROM user_sessions s
		 JOIN users u ON u.id = s.user_id
		 LEFT JOIN schools sc ON sc.id = u.school_id
		 WHERE s.token_hash = ANY($1)`,
		tokenHashes,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	result := make([]VaultSessionRow, 0, len(tokenHashes))
	for rows.Next() {
		var row VaultSessionRow
		if err := rows.Scan(
			&row.TokenHash,
			&row.ExpiresAt,
			&row.RevokedAt,
			&row.User.ID,
			&row.User.SchoolID,
			&row.User.Email,
			&row.User.Phone,
			&row.User.AvatarKey,
			&row.User.DisplayName,
			&row.User.DisplayNameEn,
			&row.User.Role,
			&row.User.PreferredLocale,
			&row.UserStatus,
			&row.SchoolName,
			&row.SchoolNameEn,
		); err != nil {
			return nil, err
		}
		row.User.IsDemo = auth.IsDemoUserID(row.User.ID)
		result = append(result, row)
	}
	return result, rows.Err()
}

func (r *AuthRepository) UpdateUserProfile(
	ctx context.Context,
	userID, displayName, displayNameEn string,
	phone, avatarKey *string,
	now time.Time,
) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	_, err := r.pool.Exec(
		ctx,
		`UPDATE users
		 SET display_name = $1, display_name_en = $2, phone = $3, avatar_key = $4, updated_at = $5
		 WHERE id = $6`,
		displayName, displayNameEn, phone, avatarKey, now.UTC(), userID,
	)
	return err
}

func (r *AuthRepository) CreatePasswordResetToken(
	ctx context.Context,
	id, userID, tokenHash string,
	expiresAt time.Time,
) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at)
		 VALUES ($1, $2, $3, $4)`,
		id, userID, tokenHash, expiresAt.UTC(),
	)
	return err
}

// ReplacePasswordResetToken invalidates all prior unused password reset tokens for userID
// and inserts a newly issued token hash atomically within a transaction.
func (r *AuthRepository) ReplacePasswordResetToken(
	ctx context.Context,
	id, userID, tokenHash string,
	now, expiresAt time.Time,
) error {
	return WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(
			ctx,
			`UPDATE password_reset_tokens SET used_at = $1 WHERE user_id = $2 AND used_at IS NULL`,
			now.UTC(), userID,
		); err != nil {
			return err
		}

		_, err := tx.Exec(
			ctx,
			`INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at)
			 VALUES ($1, $2, $3, $4)`,
			id, userID, tokenHash, expiresAt.UTC(),
		)
		return err
	})
}

func (r *AuthRepository) FindPasswordResetToken(ctx context.Context, tokenHash string) (*PasswordResetRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var row PasswordResetRow
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, user_id, expires_at, used_at
		 FROM password_reset_tokens
		 WHERE token_hash = $1
		 LIMIT 1`,
		tokenHash,
	).Scan(&row.ID, &row.UserID, &row.ExpiresAt, &row.UsedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

// ErrResetTokenAlreadyUsedOrExpired indicates an atomic reset-token claim failed because the token
// was already consumed by a concurrent request or expired.
var ErrResetTokenAlreadyUsedOrExpired = errors.New("password reset token already used or expired")

// ErrParentLinkCodeAlreadyUsedOrExpired indicates an atomic parent-link-code claim failed because
// the code was already redeemed by a concurrent request or expired.
var ErrParentLinkCodeAlreadyUsedOrExpired = errors.New("parent link code already used or expired")

// ErrParentLinkCodeLimitReached indicates the parent link code has reached its max_uses limit.
var ErrParentLinkCodeLimitReached = errors.New("parent link code usage limit reached")

// ErrParentLinkCrossSchool indicates the parent and student do not belong to the same school.
var ErrParentLinkCrossSchool = errors.New("parent link cross-school forbidden")

func (r *AuthRepository) CompletePasswordReset(
	ctx context.Context,
	resetID, userID string,
	cred auth.PasswordHashResult,
	now time.Time,
) error {
	return WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		nowUTC := now.UTC()
		tag, err := tx.Exec(
			ctx,
			`UPDATE password_reset_tokens
			 SET used_at = $1
			 WHERE id = $2
			   AND used_at IS NULL
			   AND expires_at > $1`,
			nowUTC, resetID,
		)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return ErrResetTokenAlreadyUsedOrExpired
		}

		if _, err := tx.Exec(
			ctx,
			`INSERT INTO user_credentials (user_id, password_hash, password_salt, iterations, updated_at)
			 VALUES ($1, $2, $3, $4, $5)
			 ON CONFLICT (user_id) DO UPDATE SET
			   password_hash = EXCLUDED.password_hash,
			   password_salt = EXCLUDED.password_salt,
			   iterations = EXCLUDED.iterations,
			   updated_at = EXCLUDED.updated_at`,
			userID, cred.Hash, cred.Salt, cred.Iterations, nowUTC,
		); err != nil {
			return err
		}

		_, err = tx.Exec(
			ctx,
			`UPDATE user_sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL`,
			nowUTC, userID,
		)
		return err
	})
}

func (r *AuthRepository) GetUserCredentials(ctx context.Context, userID string) (*auth.PasswordHashResult, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var cred auth.PasswordHashResult
	err := r.pool.QueryRow(
		ctx,
		`SELECT password_hash, password_salt, iterations
		 FROM user_credentials
		 WHERE user_id = $1
		 LIMIT 1`,
		userID,
	).Scan(&cred.Hash, &cred.Salt, &cred.Iterations)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &cred, nil
}

func (r *AuthRepository) UpdatePasswordAndRevokeOthers(
	ctx context.Context,
	userID string,
	cred auth.PasswordHashResult,
	keepTokenHash string,
	now time.Time,
) error {
	return WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO user_credentials (user_id, password_hash, password_salt, iterations, created_at, updated_at)
			 VALUES ($1, $2, $3, $4, $5, $5)
			 ON CONFLICT (user_id) DO UPDATE
			 SET password_hash = EXCLUDED.password_hash,
			     password_salt = EXCLUDED.password_salt,
			     iterations = EXCLUDED.iterations,
			     updated_at = EXCLUDED.updated_at`,
			userID, cred.Hash, cred.Salt, cred.Iterations, now.UTC(),
		); err != nil {
			return err
		}

		var err error
		if keepTokenHash != "" {
			_, err = tx.Exec(
				ctx,
				`UPDATE user_sessions SET revoked_at = $1
				 WHERE user_id = $2 AND revoked_at IS NULL AND token_hash != $3`,
				now.UTC(), userID, keepTokenHash,
			)
		} else {
			_, err = tx.Exec(
				ctx,
				`UPDATE user_sessions SET revoked_at = $1
				 WHERE user_id = $2 AND revoked_at IS NULL`,
				now.UTC(), userID,
			)
		}
		return err
	})
}

// -------------------- Parent-Student Link Codes & Links --------------------

func (r *AuthRepository) CreateParentLinkCode(
	ctx context.Context,
	id, studentUserID, code, createdBy string,
	maxUses int,
	expiresAt time.Time,
) (*ParentLinkCodeInfo, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if maxUses < 1 {
		maxUses = 1
	}
	if maxUses > 4 {
		maxUses = 4
	}
	var createdAt time.Time
	err := r.pool.QueryRow(
		ctx,
		`INSERT INTO parent_link_codes (id, student_user_id, code, created_by, is_used, max_uses, use_count, expires_at)
		 VALUES ($1, $2, $3, $4, 0, $5, 0, $6)
		 RETURNING created_at`,
		id, studentUserID, code, createdBy, maxUses, expiresAt.UTC(),
	).Scan(&createdAt)
	if err != nil {
		return nil, err
	}
	return &ParentLinkCodeInfo{
		ID:            id,
		StudentUserID: studentUserID,
		Code:          code,
		IsUsed:        false,
		MaxUses:       maxUses,
		UseCount:      0,
		RemainingUses: maxUses,
		ExpiresAt:     FormatISO(expiresAt),
		CreatedAt:     FormatISO(createdAt),
	}, nil
}

func (r *AuthRepository) FindReusableParentLinkCode(
	ctx context.Context,
	studentUserID string,
	maxUses int,
	now time.Time,
) (*ParentLinkCodeInfo, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	item, err := scanParentLinkCodeInfo(r.pool.QueryRow(
		ctx,
		`SELECT `+parentLinkCodeColumns+`
		 FROM parent_link_codes
		 WHERE student_user_id = $1
		   AND is_used = 0
		   AND use_count < max_uses
		   AND max_uses = $2
		   AND expires_at > $3
		 ORDER BY created_at DESC
		 LIMIT 1`,
		studentUserID, maxUses, now.UTC(),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &item, nil
}

type ParentLinkCodeCreateItem struct {
	ID            string
	StudentUserID string
	Code          string
}

func (r *AuthRepository) FindReusableParentLinkCodesByStudents(
	ctx context.Context,
	studentUserIDs []string,
	maxUses int,
	now time.Time,
) (map[string]*ParentLinkCodeInfo, error) {
	result := make(map[string]*ParentLinkCodeInfo)
	if len(studentUserIDs) == 0 {
		return result, nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}

	uniqueIDs := make([]string, 0, len(studentUserIDs))
	seen := make(map[string]struct{}, len(studentUserIDs))
	for _, sid := range studentUserIDs {
		if sid == "" {
			continue
		}
		if _, ok := seen[sid]; !ok {
			seen[sid] = struct{}{}
			uniqueIDs = append(uniqueIDs, sid)
		}
	}
	if len(uniqueIDs) == 0 {
		return result, nil
	}

	rows, err := r.pool.Query(
		ctx,
		`SELECT DISTINCT ON (student_user_id)
		        `+parentLinkCodeColumns+`
		 FROM parent_link_codes
		 WHERE student_user_id = ANY($1)
		   AND is_used = 0
		   AND use_count < max_uses
		   AND max_uses = $2
		   AND expires_at > $3
		 ORDER BY student_user_id, created_at DESC`,
		uniqueIDs, maxUses, now.UTC(),
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		item, err := scanParentLinkCodeInfo(rows)
		if err != nil {
			return nil, err
		}
		cp := item
		result[cp.StudentUserID] = &cp
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return result, nil
}

func (r *AuthRepository) BatchCreateParentLinkCodes(
	ctx context.Context,
	items []ParentLinkCodeCreateItem,
	createdBy string,
	maxUses int,
	expiresAt time.Time,
) ([]ParentLinkCodeInfo, error) {
	if len(items) == 0 {
		return []ParentLinkCodeInfo{}, nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if maxUses < 1 {
		maxUses = 1
	}
	if maxUses > 4 {
		maxUses = 4
	}

	ids := make([]string, len(items))
	studentUserIDs := make([]string, len(items))
	codes := make([]string, len(items))
	for i, item := range items {
		ids[i] = item.ID
		studentUserIDs[i] = item.StudentUserID
		codes[i] = item.Code
	}

	rows, err := r.pool.Query(
		ctx,
		`INSERT INTO parent_link_codes (id, student_user_id, code, created_by, is_used, max_uses, use_count, expires_at)
		 SELECT t.id, t.student_user_id, t.code, $1, 0, $2, 0, $3
		 FROM UNNEST($4::text[], $5::text[], $6::text[]) AS t(id, student_user_id, code)
		 RETURNING `+parentLinkCodeColumns,
		createdBy, maxUses, expiresAt.UTC(), ids, studentUserIDs, codes,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]ParentLinkCodeInfo, 0, len(items))
	for rows.Next() {
		item, err := scanParentLinkCodeInfo(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func (r *AuthRepository) ListActiveParentLinkCodes(
	ctx context.Context,
	studentUserID string,
	now time.Time,
) ([]ParentLinkCodeInfo, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT `+parentLinkCodeColumns+`
		 FROM parent_link_codes
		 WHERE student_user_id = $1 AND is_used = 0 AND use_count < max_uses AND expires_at > $2
		 ORDER BY created_at DESC
		 LIMIT 5`,
		studentUserID, now.UTC(),
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	result := make([]ParentLinkCodeInfo, 0)
	for rows.Next() {
		item, err := scanParentLinkCodeInfo(rows)
		if err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

type ParentLinkCodeRecord struct {
	ID              string
	StudentUserID   string
	StudentSchoolID string
	IsUsed          bool
	MaxUses         int
	UseCount        int
	ExpiresAt       time.Time
}

func (r *AuthRepository) FindParentLinkCodeByCode(ctx context.Context, upperCode string) (*ParentLinkCodeRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		rec       ParentLinkCodeRecord
		isUsedInt int
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT plc.id, plc.student_user_id, COALESCE(u.school_id, ''), plc.is_used, plc.max_uses, plc.use_count, plc.expires_at
		 FROM parent_link_codes plc
		 JOIN users u ON u.id = plc.student_user_id
		 WHERE UPPER(plc.code) = $1
		 LIMIT 1`,
		upperCode,
	).Scan(&rec.ID, &rec.StudentUserID, &rec.StudentSchoolID, &isUsedInt, &rec.MaxUses, &rec.UseCount, &rec.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if rec.MaxUses < 1 {
		rec.MaxUses = 1
	}
	rec.IsUsed = isUsedInt == 1 || rec.UseCount >= rec.MaxUses
	return &rec, nil
}

const (
	DefaultParentWeeklyReportTemplate = "parent_weekly_growth_brief"
	DefaultParentWeeklyReportCron     = "0 19 * * 5"
	DefaultParentWeeklyReportTimezone = "Asia/Shanghai"
	DefaultParentWeeklyReportName     = "每周孩子成长简报"
)

// DefaultParentWeeklyReportMinute 基于 studentID 的确定性哈希，将家长成长周报默认触发分钟位
// 分散到周五 19:00–19:59（0–59），算法与 PostgreSQL
// ('x' || substr(md5(trim(student_user_id)), 1, 7))::bit(28)::int % 60 完全一致。
func DefaultParentWeeklyReportMinute(studentID string) int {
	trimmed := strings.TrimSpace(studentID)
	if trimmed == "" {
		return 0
	}
	sum := md5.Sum([]byte(trimmed))
	val := (uint32(sum[0]) << 20) | (uint32(sum[1]) << 12) | (uint32(sum[2]) << 4) | (uint32(sum[3]) >> 4)
	return int(val % 60)
}

// DefaultParentWeeklyReportCronForStudent 返回按 studentID 错峰后的默认家长成长周报 Cron（{minute} 19 * * 5）。
func DefaultParentWeeklyReportCronForStudent(studentID string) string {
	return fmt.Sprintf("%d 19 * * 5", DefaultParentWeeklyReportMinute(studentID))
}

func baseFriday1900AsiaShanghai(now time.Time) time.Time {
	loc, err := time.LoadLocation(DefaultParentWeeklyReportTimezone)
	if err != nil {
		loc = time.FixedZone("CST", 8*3600)
	}
	localNow := now.In(loc)
	daysUntilFri := (int(time.Friday) - int(localNow.Weekday()) + 7) % 7
	return time.Date(localNow.Year(), localNow.Month(), localNow.Day()+daysUntilFri, 19, 0, 0, 0, loc).UTC()
}

// NextDefaultParentWeeklyReportRunAtForMinute 计算给定时间之后的下一个亚洲/上海时区周五 19:{minute}（UTC 表示）。
func NextDefaultParentWeeklyReportRunAtForMinute(now time.Time, minute int) time.Time {
	if minute < 0 || minute > 59 {
		minute = 0
	}
	candidate := baseFriday1900AsiaShanghai(now).Add(time.Duration(minute) * time.Minute)
	if !candidate.After(now.UTC()) {
		candidate = candidate.AddDate(0, 0, 7)
	}
	return candidate.UTC()
}

// NextDefaultParentWeeklyReportRunAt 计算给定时间之后的下一个亚洲/上海时区周五 19:00（UTC 表示）。
func NextDefaultParentWeeklyReportRunAt(now time.Time) time.Time {
	return NextDefaultParentWeeklyReportRunAtForMinute(now, 0)
}

func ensureDefaultParentWeeklyWorkflowTx(
	ctx context.Context,
	tx pgx.Tx,
	schoolID, parentUserID, studentUserID string,
	now time.Time,
) error {
	if strings.TrimSpace(schoolID) == "" || strings.TrimSpace(parentUserID) == "" || strings.TrimSpace(studentUserID) == "" {
		return nil
	}
	var existingID string
	err := tx.QueryRow(
		ctx,
		`SELECT id
		 FROM agent_workflows
		 WHERE school_id = $1
		   AND user_id = $2
		   AND student_id = $3
		   AND template_type = $4
		 LIMIT 1`,
		schoolID, parentUserID, studentUserID, DefaultParentWeeklyReportTemplate,
	).Scan(&existingID)
	if err == nil && existingID != "" {
		// 保留家长已有的周报计划配置（含手动切换周期或手动关闭状态），不强制覆盖。
		return nil
	}
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}

	nowUTC := now.UTC()
	minute := DefaultParentWeeklyReportMinute(studentUserID)
	cronExpr := fmt.Sprintf("%d 19 * * 5", minute)
	nextRunAt := NextDefaultParentWeeklyReportRunAtForMinute(nowUTC, minute)
	_, err = tx.Exec(
		ctx,
		`INSERT INTO agent_workflows (
			id, school_id, user_id, role, student_id, name, template_type,
			cron_expr, timezone, custom_prompt, enabled, next_run_at, created_at, updated_at
		) VALUES ($1, $2, $3, 'parent', $4, $5, $6, $7, $8, '', TRUE, $9, $10, $10)`,
		auth.NewID("agwf", 6),
		schoolID,
		parentUserID,
		studentUserID,
		DefaultParentWeeklyReportName,
		DefaultParentWeeklyReportTemplate,
		cronExpr,
		DefaultParentWeeklyReportTimezone,
		nextRunAt,
		nowUTC,
	)
	return err
}

// EnsureDefaultParentWeeklyWorkflowsBackfill 为存量已绑定且尚未配置每周成长周报计划的活跃家长
// 幂等补齐按 student_id 确定性错峰分散于周五 19:00–19:59 的默认自动周报（不覆盖用户自定义 Cron）。
func (r *AuthRepository) EnsureDefaultParentWeeklyWorkflowsBackfill(ctx context.Context, now time.Time) (int64, error) {
	if r == nil || r.pool == nil {
		return 0, nil
	}
	nowUTC := now.UTC()
	baseFriUTC := baseFriday1900AsiaShanghai(nowUTC)

	demoUserIDs := make([]string, 0, len(auth.DemoUserIDs))
	for id := range auth.DemoUserIDs {
		demoUserIDs = append(demoUserIDs, id)
	}

	// 幂等停用历史上已为演示学校或演示账号自动回填的默认成长周报定时任务，避免持续触发真实模型调用。
	if _, err := r.pool.Exec(
		ctx,
		`UPDATE agent_workflows aw
		 SET enabled = FALSE,
		     disabled_reason = COALESCE(NULLIF(aw.disabled_reason, ''), 'demo_account_excluded'),
		     disabled_at = COALESCE(aw.disabled_at, $2),
		     updated_at = $2
		 FROM schools sch
		 WHERE aw.school_id = sch.id
		   AND aw.template_type = $1
		   AND aw.enabled = TRUE
		   AND (
		     COALESCE(sch.is_demo, FALSE) = TRUE
		     OR aw.user_id = ANY($3::text[])
		     OR COALESCE(aw.student_id, '') = ANY($3::text[])
		   )`,
		DefaultParentWeeklyReportTemplate,
		nowUTC,
		demoUserIDs,
	); err != nil {
		return 0, err
	}

	tag, err := r.pool.Exec(
		ctx,
		`WITH candidates AS (
			SELECT
				'agwf_' || substr(md5(psl.parent_user_id || ':' || psl.student_user_id || ':' || $1), 1, 12) AS id,
				p.school_id,
				psl.parent_user_id,
				psl.student_user_id,
				(('x' || substr(md5(trim(psl.student_user_id)), 1, 7))::bit(28)::int % 60) AS stagger_min
			FROM parent_student_links psl
			JOIN users p ON p.id = psl.parent_user_id
			JOIN users s ON s.id = psl.student_user_id
			JOIN schools sch ON sch.id = p.school_id
			WHERE p.role = 'parent'
			  AND p.status = 'active'
			  AND s.status = 'active'
			  AND COALESCE(sch.is_demo, FALSE) = FALSE
			  AND NOT (p.id = ANY($6::text[]))
			  AND NOT (s.id = ANY($6::text[]))
			  AND COALESCE(p.school_id, '') <> ''
			  AND p.school_id = s.school_id
			  AND NOT EXISTS (
				SELECT 1
				FROM agent_workflows aw
				WHERE aw.school_id = p.school_id
				  AND aw.user_id = psl.parent_user_id
				  AND aw.student_id = psl.student_user_id
				  AND aw.template_type = $1
			  )
		)
		INSERT INTO agent_workflows (
			id, school_id, user_id, role, student_id, name, template_type,
			cron_expr, timezone, custom_prompt, enabled, next_run_at, created_at, updated_at
		)
		SELECT
			c.id,
			c.school_id,
			c.parent_user_id,
			'parent',
			c.student_user_id,
			$2,
			$1,
			c.stagger_min::text || ' 19 * * 5',
			$3,
			'',
			TRUE,
			CASE
				WHEN ($4::timestamptz + make_interval(mins => c.stagger_min)) > $5::timestamptz
					THEN ($4::timestamptz + make_interval(mins => c.stagger_min))
				ELSE ($4::timestamptz + make_interval(mins => c.stagger_min) + interval '7 days')
			END,
			$5,
			$5
		FROM candidates c
		ON CONFLICT (id) DO NOTHING`,
		DefaultParentWeeklyReportTemplate,
		DefaultParentWeeklyReportName,
		DefaultParentWeeklyReportTimezone,
		baseFriUTC,
		nowUTC,
		demoUserIDs,
	)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func redeemParentLinkCodeTx(
	ctx context.Context,
	tx pgx.Tx,
	linkID, codeID, parentUserID, studentUserID, relationship string,
	now time.Time,
) error {
	var schoolID string
	err := tx.QueryRow(
		ctx,
		`SELECT p.school_id
		 FROM users p
		 JOIN users s ON s.id = $2
		 WHERE p.id = $1
		   AND COALESCE(p.school_id, '') <> ''
		   AND p.school_id = s.school_id
		 LIMIT 1`,
		parentUserID, studentUserID,
	).Scan(&schoolID)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrParentLinkCrossSchool
	}
	if err != nil {
		return err
	}

	// Idempotent check: if this parent is already linked to the student, do not burn another use.
	var existingLinkID string
	err = tx.QueryRow(
		ctx,
		`SELECT id FROM parent_student_links
		 WHERE parent_user_id = $1 AND student_user_id = $2
		 LIMIT 1`,
		parentUserID, studentUserID,
	).Scan(&existingLinkID)
	if err == nil && existingLinkID != "" {
		if _, updErr := tx.Exec(
			ctx,
			`UPDATE parent_student_links SET relationship = $1 WHERE id = $2`,
			relationship, existingLinkID,
		); updErr != nil {
			return updErr
		}
		return ensureDefaultParentWeeklyWorkflowTx(ctx, tx, schoolID, parentUserID, studentUserID, now)
	}
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}

	nowUTC := now.UTC()
	tag, err := tx.Exec(
		ctx,
		`UPDATE parent_link_codes
		 SET use_count = use_count + 1,
		     is_used = CASE WHEN use_count + 1 >= max_uses THEN 1 ELSE 0 END,
		     used_by_parent_id = $1,
		     used_at = $2
		 WHERE id = $3
		   AND is_used = 0
		   AND use_count < max_uses
		   AND expires_at > $2`,
		parentUserID, nowUTC, codeID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		var (
			maxUses   int
			useCount  int
			expiresAt time.Time
		)
		checkErr := tx.QueryRow(
			ctx,
			`SELECT max_uses, use_count, expires_at FROM parent_link_codes WHERE id = $1`,
			codeID,
		).Scan(&maxUses, &useCount, &expiresAt)
		if checkErr == nil && expiresAt.After(nowUTC) && useCount >= maxUses {
			return ErrParentLinkCodeLimitReached
		}
		return ErrParentLinkCodeAlreadyUsedOrExpired
	}

	if _, err = tx.Exec(
		ctx,
		`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary)
		 VALUES ($1, $2, $3, $4, 1)
		 ON CONFLICT (parent_user_id, student_user_id) DO NOTHING`,
		linkID, parentUserID, studentUserID, relationship,
	); err != nil {
		return err
	}
	return ensureDefaultParentWeeklyWorkflowTx(ctx, tx, schoolID, parentUserID, studentUserID, now)
}

func (r *AuthRepository) RedeemParentLinkCode(
	ctx context.Context,
	linkID, codeID, parentUserID, studentUserID, relationship string,
	now time.Time,
) error {
	return WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		return redeemParentLinkCodeTx(ctx, tx, linkID, codeID, parentUserID, studentUserID, relationship, now)
	})
}

// CreateParentUserAndRedeemLinkCodeTx atomically creates a parent user account with credentials
// and redeems the parent-student link code inside a caller-managed transaction (e.g., WithSchoolSeatLockTx).
func (r *AuthRepository) CreateParentUserAndRedeemLinkCodeTx(
	ctx context.Context,
	tx pgx.Tx,
	user auth.AuthUser,
	profileID string,
	cred auth.PasswordHashResult,
	linkID, codeID, studentUserID, relationship string,
	now time.Time,
) error {
	if tx == nil {
		return r.CreateParentUserAndRedeemLinkCode(ctx, user, profileID, cred, linkID, codeID, studentUserID, relationship, now)
	}
	if err := createUserWithCredentialsTx(ctx, tx, user, profileID, cred); err != nil {
		return err
	}
	return redeemParentLinkCodeTx(ctx, tx, linkID, codeID, user.ID, studentUserID, relationship, now)
}

// CreateParentUserAndRedeemLinkCode atomically creates a parent user account with credentials
// and redeems the parent-student link code in a single database transaction. If redemption fails
// (e.g., concurrent exhaustion, expiration, or cross-school mismatch), the entire transaction rolls
// back so no orphan parent account or occupied phone number is left behind.
func (r *AuthRepository) CreateParentUserAndRedeemLinkCode(
	ctx context.Context,
	user auth.AuthUser,
	profileID string,
	cred auth.PasswordHashResult,
	linkID, codeID, studentUserID, relationship string,
	now time.Time,
) error {
	return WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		return r.CreateParentUserAndRedeemLinkCodeTx(ctx, tx, user, profileID, cred, linkID, codeID, studentUserID, relationship, now)
	})
}

func (r *AuthRepository) IsParentLinkedToStudent(ctx context.Context, parentUserID, studentUserID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var id string
	err := r.pool.QueryRow(
		ctx,
		`SELECT psl.id
		 FROM parent_student_links psl
		 JOIN users p ON p.id = psl.parent_user_id
		 JOIN users s ON s.id = psl.student_user_id
		 WHERE psl.parent_user_id = $1
		   AND psl.student_user_id = $2
		   AND COALESCE(p.school_id, '') <> ''
		   AND p.school_id = s.school_id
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

func (r *AuthRepository) UpdateParentChildRelationship(
	ctx context.Context,
	parentUserID, studentUserID, relationship string,
) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	_, err := r.pool.Exec(
		ctx,
		`UPDATE parent_student_links
		 SET relationship = $1
		 WHERE parent_user_id = $2 AND student_user_id = $3`,
		relationship, parentUserID, studentUserID,
	)
	return err
}

func (r *AuthRepository) UnlinkParentChild(ctx context.Context, parentUserID, studentUserID string) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	_, err := r.pool.Exec(
		ctx,
		`DELETE FROM parent_student_links
		 WHERE parent_user_id = $1 AND student_user_id = $2`,
		parentUserID, studentUserID,
	)
	return err
}

func (r *AuthRepository) ListLinkedChildren(ctx context.Context, parentUserID string) ([]LinkedChildSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`WITH linked AS (
			SELECT u.id AS student_id, u.display_name, u.display_name_en,
			       psl.relationship, psl.is_primary, psl.created_at,
			       COALESCE(gc.class_name, '未加入班级') AS class_name,
			       COALESCE(gc.class_name_en, 'Not enrolled yet') AS class_name_en
			FROM parent_student_links psl
			JOIN users p ON p.id = psl.parent_user_id
			JOIN users u ON u.id = psl.student_user_id
			LEFT JOIN role_profiles rp ON rp.user_id = u.id
			LEFT JOIN grades_classes gc ON gc.id = rp.class_id AND gc.school_id = u.school_id
			WHERE psl.parent_user_id = $1
			  AND COALESCE(p.school_id, '') <> ''
			  AND u.school_id = p.school_id
		),
		sub_stats AS (
			SELECT s.student_user_id,
			       AVG(s.score) FILTER (WHERE s.score IS NOT NULL AND COALESCE(s.grade_release_status, 'released') = 'released') AS avg_score,
			       COUNT(*) FILTER (WHERE s.status IN ('submitted', 'graded')) AS completed_cnt
			FROM submissions s
			WHERE s.student_user_id IN (SELECT student_id FROM linked)
			GROUP BY s.student_user_id
		),
		att_stats AS (
			SELECT a.student_user_id,
			       COUNT(*) AS total_att,
			       COUNT(*) FILTER (WHERE a.status = 'present') AS present_att
			FROM attendance_records a
			WHERE a.student_user_id IN (SELECT student_id FROM linked)
			GROUP BY a.student_user_id
		)
		SELECT l.student_id, l.display_name, l.display_name_en, l.relationship,
		       l.class_name, l.class_name_en,
		       ss.avg_score,
		       COALESCE(ss.completed_cnt, 0) AS completed_cnt,
		       COALESCE(a.total_att, 0) AS total_att,
		       COALESCE(a.present_att, 0) AS present_att
		FROM linked l
		LEFT JOIN sub_stats ss ON ss.student_user_id = l.student_id
		LEFT JOIN att_stats a ON a.student_user_id = l.student_id
		ORDER BY l.is_primary DESC, l.created_at ASC`,
		parentUserID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	results := make([]LinkedChildSummary, 0)
	for rows.Next() {
		var (
			studentID     string
			displayName   string
			displayNameEn string
			relationship  string
			className     string
			classNameEn   string
			avgScore      *float64
			completedCnt  int
			totalAtt      int
			presentAtt    int
		)
		if err := rows.Scan(
			&studentID, &displayName, &displayNameEn, &relationship,
			&className, &classNameEn,
			&avgScore, &completedCnt, &totalAtt, &presentAtt,
		); err != nil {
			return nil, err
		}

		attendanceRate := 100.0
		if totalAtt > 0 {
			attendanceRate = math.Round((float64(presentAtt)/float64(totalAtt))*1000) / 10
		}
		scoreInt := 0
		if avgScore != nil {
			scoreInt = int(math.Round(*avgScore))
		}
		totalAssignments := max(completedCnt, 0)

		results = append(results, LinkedChildSummary{
			StudentID:            studentID,
			DisplayName:          displayName,
			DisplayNameEn:        displayNameEn,
			Relationship:         relationship,
			ClassName:            className,
			ClassNameEn:          classNameEn,
			AttendanceRate:       attendanceRate,
			AverageScore:         scoreInt,
			CompletedAssignments: completedCnt,
			TotalAssignments:     totalAssignments,
		})
	}
	return results, rows.Err()
}

func (r *AuthRepository) FindUserIdentity(ctx context.Context, provider, providerSubject string) (*UserIdentityRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	row, err := scanUserIdentityRow(r.pool.QueryRow(
		ctx,
		`SELECT `+userIdentityColumns+`
		 FROM user_identities
		 WHERE provider = $1 AND provider_subject = $2
		 LIMIT 1`,
		strings.ToLower(strings.TrimSpace(provider)),
		strings.TrimSpace(providerSubject),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

func (r *AuthRepository) ListUserIdentities(ctx context.Context, userID string) ([]UserIdentityRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT `+userIdentityColumns+`
		 FROM user_identities
		 WHERE user_id = $1
		 ORDER BY created_at ASC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []UserIdentityRow
	for rows.Next() {
		row, err := scanUserIdentityRow(rows)
		if err != nil {
			return nil, err
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

func (r *AuthRepository) CreateUserIdentity(ctx context.Context, row UserIdentityRow) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	now := time.Now().UTC()
	createdAt := row.CreatedAt
	if createdAt.IsZero() {
		createdAt = now
	}
	updatedAt := row.UpdatedAt
	if updatedAt.IsZero() {
		updatedAt = now
	}
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO user_identities (
		   id, user_id, provider, provider_subject, email, email_verified, display_name, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
		row.ID,
		row.UserID,
		strings.ToLower(strings.TrimSpace(row.Provider)),
		strings.TrimSpace(row.ProviderSubject),
		strings.ToLower(strings.TrimSpace(row.Email)),
		row.EmailVerified,
		strings.TrimSpace(row.DisplayName),
		createdAt.UTC(),
		updatedAt.UTC(),
	)
	return err
}

func (r *AuthRepository) DeleteUserIdentity(ctx context.Context, userID, provider string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(
		ctx,
		`DELETE FROM user_identities WHERE user_id = $1 AND provider = $2`,
		userID, strings.ToLower(strings.TrimSpace(provider)),
	)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (r *AuthRepository) HasPasswordCredential(ctx context.Context, userID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var exists bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS (
		   SELECT 1 FROM user_credentials
		   WHERE user_id = $1 AND COALESCE(password_hash, '') <> ''
		 )`,
		userID,
	).Scan(&exists)
	return exists, err
}

// DeleteUserCredentials removes any local password credential for a user.
func (r *AuthRepository) DeleteUserCredentials(ctx context.Context, userID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(
		ctx,
		`DELETE FROM user_credentials WHERE user_id = $1`,
		userID,
	)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}
