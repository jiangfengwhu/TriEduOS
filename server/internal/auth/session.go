package auth

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ErrTokenInvalid is returned when a session token cannot be resolved to an active user.
var ErrTokenInvalid = errors.New("invalid token signature or claims")

// AuthUser mirrors src/shared/types.ts AuthUser for seamless API compatibility.
type AuthUser struct {
	ID              string `json:"id"`
	SchoolID        string `json:"schoolId"`
	Email           string `json:"email"`
	Phone           string `json:"phone,omitempty"`
	AvatarKey       string `json:"avatarKey,omitempty"`
	DisplayName     string `json:"displayName"`
	DisplayNameEn   string `json:"displayNameEn"`
	Role            string `json:"role"`
	PreferredLocale string `json:"preferredLocale"`
	IsDemo          bool   `json:"isDemo,omitempty"`
	IsSandbox       bool   `json:"isSandbox,omitempty"`
}

// HashSessionToken computes the lowercase SHA-256 hex digest matching src/worker/auth/crypto.ts.
func HashSessionToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// SessionResolver resolves an opaque session token against the user_sessions + users tables.
type SessionResolver interface {
	ResolveSession(ctx context.Context, rawToken string) (*AuthUser, error)
}

// PostgresSessionStore queries PostgreSQL user_sessions and users tables via pgxpool.
type PostgresSessionStore struct {
	pool *pgxpool.Pool
}

// NewPostgresSessionStore creates a PostgreSQL-backed session resolver.
func NewPostgresSessionStore(pool *pgxpool.Pool) *PostgresSessionStore {
	return &PostgresSessionStore{
		pool: pool,
	}
}

// ResolveSession validates a raw session token against user_sessions and active users.
func (s *PostgresSessionStore) ResolveSession(ctx context.Context, rawToken string) (*AuthUser, error) {
	if s == nil || s.pool == nil || rawToken == "" {
		return nil, nil
	}

	tokenHash := HashSessionToken(rawToken)

	const query = `
SELECT
  u.id,
  u.school_id,
  u.email,
  COALESCE(u.phone, ''),
  COALESCE(u.avatar_key, ''),
  u.display_name,
  u.display_name_en,
  u.role,
  u.preferred_locale
FROM user_sessions s
JOIN users u ON u.id = s.user_id
WHERE s.token_hash = $1
  AND s.revoked_at IS NULL
  AND s.expires_at > NOW()
  AND u.status = 'active'
LIMIT 1
`
	var user AuthUser
	err := s.pool.QueryRow(ctx, query, tokenHash).Scan(
		&user.ID,
		&user.SchoolID,
		&user.Email,
		&user.Phone,
		&user.AvatarKey,
		&user.DisplayName,
		&user.DisplayNameEn,
		&user.Role,
		&user.PreferredLocale,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	user.IsDemo = IsDemoUserID(user.ID)
	return &user, nil
}
