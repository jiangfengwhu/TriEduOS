package auth

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"time"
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

// SQLiteSessionStore queries SQLite user_sessions compatible with the Cloudflare D1 schema.
type SQLiteSessionStore struct {
	db  *sql.DB
	now func() time.Time
}

// NewSQLiteSessionStore creates a SQLite-backed session resolver.
func NewSQLiteSessionStore(db *sql.DB) *SQLiteSessionStore {
	return &SQLiteSessionStore{
		db:  db,
		now: func() time.Time { return time.Now().UTC() },
	}
}

// ResolveSession validates a raw session token against user_sessions and active users.
func (s *SQLiteSessionStore) ResolveSession(ctx context.Context, rawToken string) (*AuthUser, error) {
	if s == nil || s.db == nil || rawToken == "" {
		return nil, nil
	}

	tokenHash := HashSessionToken(rawToken)
	nowISO := s.now().UTC().Format("2006-01-02T15:04:05.000Z")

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
WHERE s.token_hash = ?
  AND s.revoked_at IS NULL
  AND s.expires_at > ?
  AND u.status = 'active'
LIMIT 1
`
	var user AuthUser
	err := s.db.QueryRowContext(ctx, query, tokenHash, nowISO).Scan(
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
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &user, nil
}
