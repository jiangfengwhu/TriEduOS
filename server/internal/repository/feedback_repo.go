package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	FeedbackCategoryBug         = "bug"
	FeedbackCategorySuggestion  = "suggestion"
	FeedbackCategoryNetworkSync = "network_sync"

	FeedbackStatusOpen       = "open"
	FeedbackStatusInProgress = "in_progress"
	FeedbackStatusResolved   = "resolved"
	FeedbackStatusClosed     = "closed"
)

type UserFeedbackTicket struct {
	ID              string         `json:"id"`
	ReceiptCode     string         `json:"receiptCode"`
	SchoolID        string         `json:"schoolId"`
	UserID          string         `json:"userId"`
	UserRole        string         `json:"userRole"`
	UserDisplayName string         `json:"userDisplayName"`
	Category        string         `json:"category"`
	Description     string         `json:"description"`
	Status          string         `json:"status"`
	Diagnostics     map[string]any `json:"diagnostics,omitempty"`
	RequestID       string         `json:"requestId,omitempty"`
	ResolutionNote  string         `json:"resolutionNote,omitempty"`
	ResolvedBy      string         `json:"resolvedBy,omitempty"`
	ResolvedAt      string         `json:"resolvedAt,omitempty"`
	CreatedAt       string         `json:"createdAt"`
	UpdatedAt       string         `json:"updatedAt"`
}

type CreateFeedbackInput struct {
	ID              string
	ReceiptCode     string
	SchoolID        string
	UserID          string
	UserRole        string
	UserDisplayName string
	Category        string
	Description     string
	Diagnostics     map[string]any
	RequestID       string
	CreatedAt       time.Time
}

type FeedbackListFilter struct {
	SchoolID string
	Status   string
	Category string
	UserRole string
	Query    string
	Limit    int
	Offset   int
}

type FeedbackSummary struct {
	Total      int64 `json:"total"`
	Open       int64 `json:"open"`
	InProgress int64 `json:"inProgress"`
	Resolved   int64 `json:"resolved"`
	Closed     int64 `json:"closed"`
}

type FeedbackStore interface {
	CreateFeedback(ctx context.Context, in CreateFeedbackInput) (*UserFeedbackTicket, error)
	ListFeedback(ctx context.Context, filter FeedbackListFilter) ([]UserFeedbackTicket, int64, FeedbackSummary, error)
	GetFeedbackByID(ctx context.Context, schoolID, feedbackID string) (*UserFeedbackTicket, error)
	UpdateFeedbackStatus(ctx context.Context, schoolID, feedbackID, status, resolutionNote, actorID string, now time.Time) (*UserFeedbackTicket, *UserFeedbackTicket, error)
}

type FeedbackRepository struct {
	pool *pgxpool.Pool
}

func NewFeedbackRepository(pool *pgxpool.Pool) *FeedbackRepository {
	return &FeedbackRepository{pool: pool}
}

func (r *FeedbackRepository) CreateFeedback(ctx context.Context, in CreateFeedbackInput) (*UserFeedbackTicket, error) {
	if r == nil || r.pool == nil {
		return nil, errors.New("feedback repository database pool is nil")
	}
	now := in.CreatedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	diagBytes := []byte("{}")
	if len(in.Diagnostics) > 0 {
		if b, err := json.Marshal(in.Diagnostics); err == nil {
			diagBytes = b
		}
	}

	const q = `
INSERT INTO user_feedback_tickets (
  id, receipt_code, school_id, user_id, user_role, user_display_name,
  category, description, status, diagnostics_json, request_id,
  created_at, updated_at
) VALUES (
  $1, $2, $3, $4, $5, $6,
  $7, $8, 'open', $9::jsonb, $10,
  $11, $11
)
RETURNING id, receipt_code, school_id, user_id, user_role, user_display_name,
          category, description, status, diagnostics_json, request_id,
          resolution_note, resolved_by, resolved_at, created_at, updated_at
`
	row := r.pool.QueryRow(ctx, q,
		in.ID,
		in.ReceiptCode,
		in.SchoolID,
		in.UserID,
		in.UserRole,
		in.UserDisplayName,
		in.Category,
		in.Description,
		string(diagBytes),
		in.RequestID,
		now,
	)
	return scanFeedbackRow(row)
}

func (r *FeedbackRepository) ListFeedback(ctx context.Context, filter FeedbackListFilter) ([]UserFeedbackTicket, int64, FeedbackSummary, error) {
	if r == nil || r.pool == nil {
		return []UserFeedbackTicket{}, 0, FeedbackSummary{}, nil
	}

	schoolID := strings.TrimSpace(filter.SchoolID)
	if schoolID == "" {
		return []UserFeedbackTicket{}, 0, FeedbackSummary{}, nil
	}

	limit := filter.Limit
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	offset := filter.Offset
	if offset < 0 {
		offset = 0
	}

	// Summary counts for the entire school (regardless of status filter)
	var summary FeedbackSummary
	const summaryQ = `
SELECT
  COUNT(*) AS total,
  COUNT(*) FILTER (WHERE status = 'open') AS open_cnt,
  COUNT(*) FILTER (WHERE status = 'in_progress') AS in_progress_cnt,
  COUNT(*) FILTER (WHERE status = 'resolved') AS resolved_cnt,
  COUNT(*) FILTER (WHERE status = 'closed') AS closed_cnt
FROM user_feedback_tickets
WHERE school_id = $1
`
	if err := r.pool.QueryRow(ctx, summaryQ, schoolID).Scan(
		&summary.Total,
		&summary.Open,
		&summary.InProgress,
		&summary.Resolved,
		&summary.Closed,
	); err != nil {
		return nil, 0, FeedbackSummary{}, err
	}

	where := []string{"school_id = $1"}
	args := []any{schoolID}
	argIdx := 2

	if st := strings.TrimSpace(filter.Status); st != "" && st != "all" {
		where = append(where, fmt.Sprintf("status = $%d", argIdx))
		args = append(args, st)
		argIdx++
	}
	if cat := strings.TrimSpace(filter.Category); cat != "" && cat != "all" {
		where = append(where, fmt.Sprintf("category = $%d", argIdx))
		args = append(args, cat)
		argIdx++
	}
	if role := strings.TrimSpace(filter.UserRole); role != "" && role != "all" {
		where = append(where, fmt.Sprintf("user_role = $%d", argIdx))
		args = append(args, role)
		argIdx++
	}
	if q := strings.TrimSpace(filter.Query); q != "" {
		pattern := "%" + q + "%"
		where = append(where, fmt.Sprintf("(receipt_code ILIKE $%d OR description ILIKE $%d OR user_display_name ILIKE $%d)", argIdx, argIdx, argIdx))
		args = append(args, pattern)
		argIdx++
	}

	whereClause := strings.Join(where, " AND ")

	var total int64
	countQ := "SELECT COUNT(*) FROM user_feedback_tickets WHERE " + whereClause
	if err := r.pool.QueryRow(ctx, countQ, args...).Scan(&total); err != nil {
		return nil, 0, FeedbackSummary{}, err
	}

	listQ := fmt.Sprintf(`
SELECT id, receipt_code, school_id, user_id, user_role, user_display_name,
       category, description, status, diagnostics_json, request_id,
       resolution_note, resolved_by, resolved_at, created_at, updated_at
FROM user_feedback_tickets
WHERE %s
ORDER BY created_at DESC
LIMIT $%d OFFSET $%d
`, whereClause, argIdx, argIdx+1)
	args = append(args, limit, offset)

	rows, err := r.pool.Query(ctx, listQ, args...)
	if err != nil {
		return nil, 0, FeedbackSummary{}, err
	}
	defer rows.Close()

	items := make([]UserFeedbackTicket, 0, limit)
	for rows.Next() {
		item, scanErr := scanFeedbackRow(rows)
		if scanErr != nil {
			return nil, 0, FeedbackSummary{}, scanErr
		}
		items = append(items, *item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, FeedbackSummary{}, err
	}
	return items, total, summary, nil
}

func (r *FeedbackRepository) GetFeedbackByID(ctx context.Context, schoolID, feedbackID string) (*UserFeedbackTicket, error) {
	if r == nil || r.pool == nil {
		return nil, pgx.ErrNoRows
	}
	const q = `
SELECT id, receipt_code, school_id, user_id, user_role, user_display_name,
       category, description, status, diagnostics_json, request_id,
       resolution_note, resolved_by, resolved_at, created_at, updated_at
FROM user_feedback_tickets
WHERE school_id = $1 AND id = $2
`
	return scanFeedbackRow(r.pool.QueryRow(ctx, q, strings.TrimSpace(schoolID), strings.TrimSpace(feedbackID)))
}

func (r *FeedbackRepository) UpdateFeedbackStatus(
	ctx context.Context,
	schoolID, feedbackID, status, resolutionNote, actorID string,
	now time.Time,
) (*UserFeedbackTicket, *UserFeedbackTicket, error) {
	if r == nil || r.pool == nil {
		return nil, nil, pgx.ErrNoRows
	}
	before, err := r.GetFeedbackByID(ctx, schoolID, feedbackID)
	if err != nil {
		return nil, nil, err
	}

	ts := now.UTC()
	if ts.IsZero() {
		ts = time.Now().UTC()
	}

	var resolvedAt *time.Time
	resolvedBy := ""
	if status == FeedbackStatusResolved || status == FeedbackStatusClosed {
		resolvedAt = &ts
		resolvedBy = strings.TrimSpace(actorID)
	}

	const q = `
UPDATE user_feedback_tickets
SET status = $3,
    resolution_note = CASE WHEN $4 <> '' THEN $4 ELSE resolution_note END,
    resolved_by = CASE WHEN $3 IN ('resolved', 'closed') THEN $5 ELSE '' END,
    resolved_at = $6,
    updated_at = $7
WHERE school_id = $1 AND id = $2
RETURNING id, receipt_code, school_id, user_id, user_role, user_display_name,
          category, description, status, diagnostics_json, request_id,
          resolution_note, resolved_by, resolved_at, created_at, updated_at
`
	updated, err := scanFeedbackRow(r.pool.QueryRow(ctx, q,
		strings.TrimSpace(schoolID),
		strings.TrimSpace(feedbackID),
		status,
		strings.TrimSpace(resolutionNote),
		resolvedBy,
		resolvedAt,
		ts,
	))
	if err != nil {
		return nil, nil, err
	}
	return before, updated, nil
}

type feedbackRowScanner interface {
	Scan(dest ...any) error
}

func scanFeedbackRow(row feedbackRowScanner) (*UserFeedbackTicket, error) {
	var t UserFeedbackTicket
	var diagRaw []byte
	var resolvedAt *time.Time
	var createdAt, updatedAt time.Time
	err := row.Scan(
		&t.ID,
		&t.ReceiptCode,
		&t.SchoolID,
		&t.UserID,
		&t.UserRole,
		&t.UserDisplayName,
		&t.Category,
		&t.Description,
		&t.Status,
		&diagRaw,
		&t.RequestID,
		&t.ResolutionNote,
		&t.ResolvedBy,
		&resolvedAt,
		&createdAt,
		&updatedAt,
	)
	if err != nil {
		return nil, err
	}
	if len(diagRaw) > 0 {
		var parsed map[string]any
		if json.Unmarshal(diagRaw, &parsed) == nil && len(parsed) > 0 {
			t.Diagnostics = parsed
		}
	}
	if resolvedAt != nil {
		t.ResolvedAt = FormatISO(*resolvedAt)
	}
	t.CreatedAt = FormatISO(createdAt)
	t.UpdatedAt = FormatISO(updatedAt)
	return &t, nil
}

// MemoryFeedbackStore provides a thread-safe in-memory FeedbackStore for unit testing
// and DB-less router smoke tests.
type MemoryFeedbackStore struct {
	mu      sync.RWMutex
	tickets []UserFeedbackTicket
}

func NewMemoryFeedbackStore() *MemoryFeedbackStore {
	return &MemoryFeedbackStore{}
}

func (s *MemoryFeedbackStore) CreateFeedback(_ context.Context, in CreateFeedbackInput) (*UserFeedbackTicket, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := in.CreatedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	t := UserFeedbackTicket{
		ID:              in.ID,
		ReceiptCode:     in.ReceiptCode,
		SchoolID:        in.SchoolID,
		UserID:          in.UserID,
		UserRole:        in.UserRole,
		UserDisplayName: in.UserDisplayName,
		Category:        in.Category,
		Description:     in.Description,
		Status:          FeedbackStatusOpen,
		Diagnostics:     in.Diagnostics,
		RequestID:       in.RequestID,
		CreatedAt:       FormatISO(now),
		UpdatedAt:       FormatISO(now),
	}
	s.tickets = append(s.tickets, t)
	cp := t
	return &cp, nil
}

func (s *MemoryFeedbackStore) ListFeedback(_ context.Context, filter FeedbackListFilter) ([]UserFeedbackTicket, int64, FeedbackSummary, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	schoolID := strings.TrimSpace(filter.SchoolID)
	var summary FeedbackSummary
	matched := make([]UserFeedbackTicket, 0)
	qLower := strings.ToLower(strings.TrimSpace(filter.Query))

	for i := len(s.tickets) - 1; i >= 0; i-- {
		t := s.tickets[i]
		if t.SchoolID != schoolID {
			continue
		}
		summary.Total++
		switch t.Status {
		case FeedbackStatusOpen:
			summary.Open++
		case FeedbackStatusInProgress:
			summary.InProgress++
		case FeedbackStatusResolved:
			summary.Resolved++
		case FeedbackStatusClosed:
			summary.Closed++
		}
		if filter.Status != "" && filter.Status != "all" && t.Status != filter.Status {
			continue
		}
		if filter.Category != "" && filter.Category != "all" && t.Category != filter.Category {
			continue
		}
		if filter.UserRole != "" && filter.UserRole != "all" && t.UserRole != filter.UserRole {
			continue
		}
		if qLower != "" {
			if !strings.Contains(strings.ToLower(t.ReceiptCode), qLower) &&
				!strings.Contains(strings.ToLower(t.Description), qLower) &&
				!strings.Contains(strings.ToLower(t.UserDisplayName), qLower) {
				continue
			}
		}
		matched = append(matched, t)
	}

	total := int64(len(matched))
	offset := filter.Offset
	if offset < 0 {
		offset = 0
	}
	limit := filter.Limit
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	if offset >= len(matched) {
		return []UserFeedbackTicket{}, total, summary, nil
	}
	end := offset + limit
	if end > len(matched) {
		end = len(matched)
	}
	return matched[offset:end], total, summary, nil
}

func (s *MemoryFeedbackStore) GetFeedbackByID(_ context.Context, schoolID, feedbackID string) (*UserFeedbackTicket, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, t := range s.tickets {
		if t.SchoolID == schoolID && t.ID == feedbackID {
			cp := t
			return &cp, nil
		}
	}
	return nil, pgx.ErrNoRows
}

func (s *MemoryFeedbackStore) UpdateFeedbackStatus(
	_ context.Context,
	schoolID, feedbackID, status, resolutionNote, actorID string,
	now time.Time,
) (*UserFeedbackTicket, *UserFeedbackTicket, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ts := now.UTC()
	if ts.IsZero() {
		ts = time.Now().UTC()
	}
	for i := range s.tickets {
		if s.tickets[i].SchoolID == schoolID && s.tickets[i].ID == feedbackID {
			before := s.tickets[i]
			s.tickets[i].Status = status
			if trimmed := strings.TrimSpace(resolutionNote); trimmed != "" {
				s.tickets[i].ResolutionNote = trimmed
			}
			if status == FeedbackStatusResolved || status == FeedbackStatusClosed {
				s.tickets[i].ResolvedBy = strings.TrimSpace(actorID)
				s.tickets[i].ResolvedAt = FormatISO(ts)
			} else {
				s.tickets[i].ResolvedBy = ""
				s.tickets[i].ResolvedAt = ""
			}
			s.tickets[i].UpdatedAt = FormatISO(ts)
			after := s.tickets[i]
			return &before, &after, nil
		}
	}
	return nil, nil, pgx.ErrNoRows
}
