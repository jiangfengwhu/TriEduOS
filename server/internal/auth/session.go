package auth

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// HashSessionToken computes the lowercase SHA-256 hex digest matching src/worker/auth/crypto.ts.
func HashSessionToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// SessionResolver resolves an opaque session token against the existing user_sessions + users tables.
type SessionResolver interface {
	ResolveSession(ctx context.Context, rawToken string) (*AuthUser, error)
}

// PostgresSessionStore queries PostgreSQL user_sessions compatible with the TriEduOS schema.
type PostgresSessionStore struct {
	pool *pgxpool.Pool
	now  func() time.Time
}

// NewPostgresSessionStore creates a PostgreSQL-backed session resolver.
func NewPostgresSessionStore(pool *pgxpool.Pool) *PostgresSessionStore {
	return &PostgresSessionStore{
		pool: pool,
		now:  func() time.Time { return time.Now().UTC() },
	}
}

// ResolveSession validates a raw session token against user_sessions and active users.
func (s *PostgresSessionStore) ResolveSession(ctx context.Context, rawToken string) (*AuthUser, error) {
	if s == nil || s.pool == nil || rawToken == "" {
		return nil, nil
	}

	tokenHash := HashSessionToken(rawToken)
	nowUTC := s.now().UTC()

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
  AND s.expires_at > $2
  AND u.status = 'active'
LIMIT 1
`
	var user AuthUser
	err := s.pool.QueryRow(ctx, query, tokenHash, nowUTC).Scan(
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
	return &user, nil
}
