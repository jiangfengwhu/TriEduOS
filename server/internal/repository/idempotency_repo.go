package repository

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type IdempotencyClaimOutcome string

const (
	IdempotencyOutcomeAcquired     IdempotencyClaimOutcome = "acquired"
	IdempotencyOutcomeReplay       IdempotencyClaimOutcome = "replay"
	IdempotencyOutcomeInProgress   IdempotencyClaimOutcome = "in_progress"
	IdempotencyOutcomeHashConflict IdempotencyClaimOutcome = "hash_conflict"
)

type IdempotencyRecord struct {
	ScopeKey            string
	IdempotencyKey      string
	RequestHash         string
	Status              string
	ResponseStatus      int
	ResponseBody        string
	ResponseContentType string
	CreatedAt           time.Time
	ExpiresAt           time.Time
}

type IdempotencyClaimResult struct {
	Outcome IdempotencyClaimOutcome
	Record  *IdempotencyRecord
}

type IdempotencyStore interface {
	Claim(ctx context.Context, scopeKey, idempotencyKey, requestHash string, ttl time.Duration) (IdempotencyClaimResult, error)
	Complete(ctx context.Context, scopeKey, idempotencyKey string, statusCode int, contentType, body string) error
	Release(ctx context.Context, scopeKey, idempotencyKey string) error
	CleanupExpired(ctx context.Context, now time.Time) (int64, error)
}

type PostgresIdempotencyStore struct {
	pool *pgxpool.Pool
}

func NewPostgresIdempotencyStore(pool *pgxpool.Pool) *PostgresIdempotencyStore {
	return &PostgresIdempotencyStore{pool: pool}
}

func (s *PostgresIdempotencyStore) Claim(
	ctx context.Context,
	scopeKey, idempotencyKey, requestHash string,
	ttl time.Duration,
) (IdempotencyClaimResult, error) {
	if s == nil || s.pool == nil {
		return IdempotencyClaimResult{Outcome: IdempotencyOutcomeAcquired}, nil
	}
	now := time.Now().UTC()
	if ttl <= 0 {
		ttl = 24 * time.Hour
	}
	expiresAt := now.Add(ttl)

	// Opportunistically remove expired entry for the same key before attempting atomic insert.
	const deleteExpiredQ = `
DELETE FROM http_idempotency_keys
WHERE scope_key = $1 AND idempotency_key = $2 AND expires_at <= $3
`
	_, _ = s.pool.Exec(ctx, deleteExpiredQ, scopeKey, idempotencyKey, now)

	const insertQ = `
INSERT INTO http_idempotency_keys (
  scope_key, idempotency_key, request_hash, status, created_at, expires_at
) VALUES ($1, $2, $3, 'processing', $4, $5)
ON CONFLICT (scope_key, idempotency_key) DO NOTHING
`
	tag, err := s.pool.Exec(ctx, insertQ, scopeKey, idempotencyKey, requestHash, now, expiresAt)
	if err != nil {
		return IdempotencyClaimResult{}, err
	}
	if tag.RowsAffected() == 1 {
		return IdempotencyClaimResult{Outcome: IdempotencyOutcomeAcquired}, nil
	}

	// Conflict: load existing record
	const selectQ = `
SELECT scope_key, idempotency_key, request_hash, status,
       response_status, response_body, response_content_type,
       created_at, expires_at
FROM http_idempotency_keys
WHERE scope_key = $1 AND idempotency_key = $2
`
	var rec IdempotencyRecord
	err = s.pool.QueryRow(ctx, selectQ, scopeKey, idempotencyKey).Scan(
		&rec.ScopeKey,
		&rec.IdempotencyKey,
		&rec.RequestHash,
		&rec.Status,
		&rec.ResponseStatus,
		&rec.ResponseBody,
		&rec.ResponseContentType,
		&rec.CreatedAt,
		&rec.ExpiresAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// Concurrent release happened; treat as retryable conflict.
			return IdempotencyClaimResult{Outcome: IdempotencyOutcomeInProgress}, nil
		}
		return IdempotencyClaimResult{}, err
	}

	if rec.RequestHash != requestHash {
		return IdempotencyClaimResult{
			Outcome: IdempotencyOutcomeHashConflict,
			Record:  &rec,
		}, nil
	}
	if rec.Status == "completed" {
		return IdempotencyClaimResult{
			Outcome: IdempotencyOutcomeReplay,
			Record:  &rec,
		}, nil
	}
	return IdempotencyClaimResult{
		Outcome: IdempotencyOutcomeInProgress,
		Record:  &rec,
	}, nil
}

func (s *PostgresIdempotencyStore) Complete(
	ctx context.Context,
	scopeKey, idempotencyKey string,
	statusCode int,
	contentType, body string,
) error {
	if s == nil || s.pool == nil {
		return nil
	}
	if contentType == "" {
		contentType = "application/json; charset=utf-8"
	}
	const q = `
UPDATE http_idempotency_keys
SET status = 'completed',
    response_status = $3,
    response_content_type = $4,
    response_body = $5
WHERE scope_key = $1 AND idempotency_key = $2
`
	_, err := s.pool.Exec(ctx, q, scopeKey, idempotencyKey, statusCode, contentType, body)
	return err
}

func (s *PostgresIdempotencyStore) Release(ctx context.Context, scopeKey, idempotencyKey string) error {
	if s == nil || s.pool == nil {
		return nil
	}
	const q = `
DELETE FROM http_idempotency_keys
WHERE scope_key = $1 AND idempotency_key = $2 AND status = 'processing'
`
	_, err := s.pool.Exec(ctx, q, scopeKey, idempotencyKey)
	return err
}

func (s *PostgresIdempotencyStore) CleanupExpired(ctx context.Context, now time.Time) (int64, error) {
	if s == nil || s.pool == nil {
		return 0, nil
	}
	if now.IsZero() {
		now = time.Now().UTC()
	}
	tag, err := s.pool.Exec(ctx, `DELETE FROM http_idempotency_keys WHERE expires_at <= $1`, now.UTC())
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// MemoryIdempotencyStore is a thread-safe in-memory IdempotencyStore for unit tests
// and DB-less environments.
type MemoryIdempotencyStore struct {
	mu      sync.Mutex
	entries map[string]IdempotencyRecord
}

func NewMemoryIdempotencyStore() *MemoryIdempotencyStore {
	return &MemoryIdempotencyStore{
		entries: make(map[string]IdempotencyRecord),
	}
}

func (s *MemoryIdempotencyStore) mapKey(scopeKey, idempotencyKey string) string {
	return scopeKey + "\x00" + idempotencyKey
}

func (s *MemoryIdempotencyStore) Claim(
	_ context.Context,
	scopeKey, idempotencyKey, requestHash string,
	ttl time.Duration,
) (IdempotencyClaimResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	if ttl <= 0 {
		ttl = 24 * time.Hour
	}
	k := s.mapKey(scopeKey, idempotencyKey)
	if existing, ok := s.entries[k]; ok {
		if !existing.ExpiresAt.After(now) {
			delete(s.entries, k)
		} else {
			cp := existing
			if existing.RequestHash != requestHash {
				return IdempotencyClaimResult{Outcome: IdempotencyOutcomeHashConflict, Record: &cp}, nil
			}
			if existing.Status == "completed" {
				return IdempotencyClaimResult{Outcome: IdempotencyOutcomeReplay, Record: &cp}, nil
			}
			return IdempotencyClaimResult{Outcome: IdempotencyOutcomeInProgress, Record: &cp}, nil
		}
	}
	s.entries[k] = IdempotencyRecord{
		ScopeKey:       scopeKey,
		IdempotencyKey: idempotencyKey,
		RequestHash:    requestHash,
		Status:         "processing",
		CreatedAt:      now,
		ExpiresAt:      now.Add(ttl),
	}
	return IdempotencyClaimResult{Outcome: IdempotencyOutcomeAcquired}, nil
}

func (s *MemoryIdempotencyStore) Complete(
	_ context.Context,
	scopeKey, idempotencyKey string,
	statusCode int,
	contentType, body string,
) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := s.mapKey(scopeKey, idempotencyKey)
	rec, ok := s.entries[k]
	if !ok {
		return nil
	}
	if contentType == "" {
		contentType = "application/json; charset=utf-8"
	}
	rec.Status = "completed"
	rec.ResponseStatus = statusCode
	rec.ResponseContentType = contentType
	rec.ResponseBody = body
	s.entries[k] = rec
	return nil
}

func (s *MemoryIdempotencyStore) Release(_ context.Context, scopeKey, idempotencyKey string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := s.mapKey(scopeKey, idempotencyKey)
	if rec, ok := s.entries[k]; ok && rec.Status == "processing" {
		delete(s.entries, k)
	}
	return nil
}

func (s *MemoryIdempotencyStore) CleanupExpired(_ context.Context, now time.Time) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	var removed int64
	for k, rec := range s.entries {
		if !rec.ExpiresAt.After(now) {
			delete(s.entries, k)
			removed++
		}
	}
	return removed, nil
}
