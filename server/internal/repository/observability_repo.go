package repository

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

const (
	ErrorScopeSchool = "school"
	ErrorScopeSystem = "system"
	ErrorScopeAll    = "all"

	ErrorGroupStatusOpen     = "open"
	ErrorGroupStatusResolved = "resolved"
	ErrorGroupStatusIgnored  = "ignored"
)

// ObservabilityErrorGroup represents an aggregated error group keyed by (school_id, fingerprint).
type ObservabilityErrorGroup struct {
	ID                string   `json:"id"`
	SchoolID          string   `json:"schoolId,omitempty"`
	Fingerprint       string   `json:"fingerprint"`
	Source            string   `json:"source"`
	ErrorType         string   `json:"errorType"`
	NormalizedMessage string   `json:"normalizedMessage"`
	SampleMessage     string   `json:"sampleMessage"`
	SampleStack       string   `json:"sampleStack,omitempty"`
	Route             string   `json:"route"`
	ReleaseVersion    string   `json:"releaseVersion"`
	StatusCode        *int     `json:"statusCode,omitempty"`
	AffectedRoles     []string `json:"affectedRoles"`
	OccurrenceCount   int64    `json:"occurrenceCount"`
	Status            string   `json:"status"`
	ResolvedAt        string   `json:"resolvedAt,omitempty"`
	ResolvedBy        string   `json:"resolvedBy,omitempty"`
	ResolvedInRelease string   `json:"resolvedInRelease,omitempty"`
	FirstSeenAt       string   `json:"firstSeenAt"`
	LastSeenAt        string   `json:"lastSeenAt"`
}

// ErrorGroupSummary contains full aggregate KPI metrics across all matching error groups (not limited to current page).
type ErrorGroupSummary struct {
	TotalGroups      int64  `json:"totalGroups"`
	TotalOccurrences int64  `json:"totalOccurrences"`
	FrontendGroups   int64  `json:"frontendGroups"`
	BackendGroups    int64  `json:"backendGroups"`
	LatestRelease    string `json:"latestRelease"`
}

// ObservabilityErrorEvent represents a single sampled occurrence of an error.
type ObservabilityErrorEvent struct {
	ID             string         `json:"id"`
	SchoolID       string         `json:"schoolId,omitempty"`
	GroupID        string         `json:"groupId"`
	EventID        string         `json:"eventId,omitempty"`
	RequestID      string         `json:"requestId,omitempty"`
	Source         string         `json:"source"`
	ErrorType      string         `json:"errorType"`
	Message        string         `json:"message"`
	Stack          string         `json:"stack,omitempty"`
	Route          string         `json:"route"`
	ReleaseVersion string         `json:"releaseVersion"`
	Role           string         `json:"role"`
	HTTPStatus     *int           `json:"httpStatus,omitempty"`
	Metadata       map[string]any `json:"metadata,omitempty"`
	CreatedAt      string         `json:"createdAt"`
}

// RecordErrorInput is the sanitized persistence payload for a single error event.
type RecordErrorInput struct {
	SchoolID          string
	Fingerprint       string
	Source            string
	ErrorType         string
	NormalizedMessage string
	Message           string
	Stack             string
	Route             string
	ReleaseVersion    string
	Role              string
	EventID           string
	RequestID         string
	HTTPStatus        *int
	Metadata          map[string]any
	SampleEvent       bool
	OccurredAt        time.Time
}

// ErrorGroupFilter controls admin queries over observability_error_groups.
type ErrorGroupFilter struct {
	SchoolID       string
	Scope          string // "school" (default) | "system" | "all"
	Status         string // "open" | "resolved" | "ignored" | "all" | ""
	Source         string
	ReleaseVersion string
	Route          string
	Role           string
	From           *time.Time
	To             *time.Time
	SortBy         string // "last_seen" (default) | "count"
	Limit          int
	Offset         int
}

// ErrorEventFilter controls admin queries over observability_error_events.
type ErrorEventFilter struct {
	SchoolID       string
	Scope          string // "school" (default) | "system" | "all"
	EventID        string
	RequestID      string
	GroupID        string
	Source         string
	ReleaseVersion string
	Route          string
	Role           string
	From           *time.Time
	To             *time.Time
	Limit          int
	Offset         int
}

// CleanupResult summarizes rows removed in a TTL cleanup run.
type CleanupResult struct {
	DeletedEvents int64
	DeletedGroups int64
}

// RecordErrorResult reports the persisted group ID and PostgreSQL-anchored state transitions.
type RecordErrorResult struct {
	GroupID  string
	IsNew    bool
	Reopened bool
}

// ObservabilityStore defines persistence operations for error aggregation and diagnostics.
type ObservabilityStore interface {
	RecordError(ctx context.Context, in RecordErrorInput) (RecordErrorResult, error)
	ListErrorGroups(ctx context.Context, filter ErrorGroupFilter) ([]ObservabilityErrorGroup, int64, error)
	SummarizeErrorGroups(ctx context.Context, filter ErrorGroupFilter) (ErrorGroupSummary, error)
	GetErrorGroupByID(ctx context.Context, groupID string) (*ObservabilityErrorGroup, error)
	UpdateErrorGroupStatus(ctx context.Context, groupID, status, resolvedBy, resolvedInRelease string, resolvedAt *time.Time) (*ObservabilityErrorGroup, error)
	ListErrorEvents(ctx context.Context, filter ErrorEventFilter) ([]ObservabilityErrorEvent, int64, error)
	CleanupExpired(ctx context.Context, eventBefore, groupBefore time.Time, batchSize int) (CleanupResult, error)
}

// ObservabilityBatchStore is an optional batch-write extension implemented by ObservabilityRepository
// to collapse per-event SQL round-trips into batched statements (groups upsert + sampled events insert).
type ObservabilityBatchStore interface {
	RecordErrorBatch(ctx context.Context, inputs []RecordErrorInput) ([]RecordErrorResult, error)
}

var _ ObservabilityBatchStore = (*ObservabilityRepository)(nil)

// ObservabilityRepository implements ObservabilityStore backed by PostgreSQL 16.
type ObservabilityRepository struct {
	pool              *pgxpool.Pool
	cleanupMaxBatches int
}

func NewObservabilityRepository(pool *pgxpool.Pool) *ObservabilityRepository {
	return &ObservabilityRepository{
		pool:              pool,
		cleanupMaxBatches: 200,
	}
}

func (r *ObservabilityRepository) RecordError(ctx context.Context, in RecordErrorInput) (RecordErrorResult, error) {
	if r == nil || r.pool == nil {
		return RecordErrorResult{}, nil
	}
	now := in.OccurredAt
	if now.IsZero() {
		now = time.Now().UTC()
	}
	role := strings.TrimSpace(in.Role)
	if role == "" {
		role = "anonymous"
	}
	schoolID := strings.TrimSpace(in.SchoolID)

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return RecordErrorResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var prevStatus string
	if err := tx.QueryRow(ctx, `
		SELECT status
		FROM observability_error_groups
		WHERE school_id = $1 AND fingerprint = $2
		FOR UPDATE
	`, schoolID, in.Fingerprint).Scan(&prevStatus); err != nil && err != pgx.ErrNoRows {
		return RecordErrorResult{}, err
	}

	groupID := auth.NewID("egrp", 12)
	var resolvedGroupID string
	var isNew bool
	var postStatus string
	err = tx.QueryRow(ctx, `
		INSERT INTO observability_error_groups (
			id, school_id, fingerprint, source, error_type, normalized_message,
			sample_message, sample_stack, route, release_version, status_code,
			affected_roles, occurrence_count, first_seen_at, last_seen_at, created_at, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6,
			$7, $8, $9, $10, $11,
			ARRAY[$12]::text[], 1, $13, $13, $13, $13
		)
		ON CONFLICT (school_id, fingerprint) DO UPDATE SET
			occurrence_count = observability_error_groups.occurrence_count + 1,
			last_seen_at = GREATEST(observability_error_groups.last_seen_at, EXCLUDED.last_seen_at),
			updated_at = EXCLUDED.updated_at,
			sample_message = EXCLUDED.sample_message,
			sample_stack = CASE WHEN EXCLUDED.sample_stack <> '' THEN EXCLUDED.sample_stack ELSE observability_error_groups.sample_stack END,
			release_version = CASE WHEN EXCLUDED.release_version <> '' THEN EXCLUDED.release_version ELSE observability_error_groups.release_version END,
			status_code = COALESCE(EXCLUDED.status_code, observability_error_groups.status_code),
			affected_roles = CASE
				WHEN $12 = ANY(observability_error_groups.affected_roles) THEN observability_error_groups.affected_roles
				ELSE array_append(observability_error_groups.affected_roles, $12)
			END,
			status = CASE
				WHEN observability_error_groups.status = 'resolved'
				 AND (
					observability_error_groups.resolved_in_release = ''
					OR EXCLUDED.release_version = ''
					OR EXCLUDED.release_version <> observability_error_groups.resolved_in_release
				 )
				THEN 'open'
				ELSE observability_error_groups.status
			END,
			resolved_at = CASE
				WHEN observability_error_groups.status = 'resolved'
				 AND (
					observability_error_groups.resolved_in_release = ''
					OR EXCLUDED.release_version = ''
					OR EXCLUDED.release_version <> observability_error_groups.resolved_in_release
				 )
				THEN NULL
				ELSE observability_error_groups.resolved_at
			END,
			resolved_by = CASE
				WHEN observability_error_groups.status = 'resolved'
				 AND (
					observability_error_groups.resolved_in_release = ''
					OR EXCLUDED.release_version = ''
					OR EXCLUDED.release_version <> observability_error_groups.resolved_in_release
				 )
				THEN ''
				ELSE observability_error_groups.resolved_by
			END,
			resolved_in_release = CASE
				WHEN observability_error_groups.status = 'resolved'
				 AND (
					observability_error_groups.resolved_in_release = ''
					OR EXCLUDED.release_version = ''
					OR EXCLUDED.release_version <> observability_error_groups.resolved_in_release
				 )
				THEN ''
				ELSE observability_error_groups.resolved_in_release
			END
		RETURNING id, (xmax = 0) AS is_new, status
	`,
		groupID,
		schoolID,
		in.Fingerprint,
		in.Source,
		in.ErrorType,
		in.NormalizedMessage,
		in.Message,
		in.Stack,
		in.Route,
		in.ReleaseVersion,
		in.HTTPStatus,
		role,
		now,
	).Scan(&resolvedGroupID, &isNew, &postStatus)
	if err != nil {
		return RecordErrorResult{}, err
	}

	if in.SampleEvent {
		metaJSON := []byte("{}")
		if len(in.Metadata) > 0 {
			if encoded, mErr := json.Marshal(in.Metadata); mErr == nil {
				metaJSON = encoded
			}
		}
		eventRowID := auth.NewID("eevt", 12)
		_, err = tx.Exec(ctx, `
			INSERT INTO observability_error_events (
				id, school_id, group_id, event_id, request_id, source, error_type,
				message, stack, route, release_version, role, http_status, metadata, created_at
			) VALUES (
				$1, $2, $3, $4, $5, $6, $7,
				$8, $9, $10, $11, $12, $13, $14::jsonb, $15
			)
		`,
			eventRowID,
			schoolID,
			resolvedGroupID,
			in.EventID,
			in.RequestID,
			in.Source,
			in.ErrorType,
			in.Message,
			in.Stack,
			in.Route,
			in.ReleaseVersion,
			role,
			in.HTTPStatus,
			string(metaJSON),
			now,
		)
		if err != nil {
			return RecordErrorResult{}, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return RecordErrorResult{}, err
	}

	reopened := !isNew && prevStatus == ErrorGroupStatusResolved && postStatus == ErrorGroupStatusOpen
	return RecordErrorResult{
		GroupID:  resolvedGroupID,
		IsNew:    isNew,
		Reopened: reopened,
	}, nil
}

type aggregatedErrorGroup struct {
	key               string
	id                string
	schoolID          string
	fingerprint       string
	source            string
	errorType         string
	normalizedMessage string
	sampleMessage     string
	sampleStack       string
	route             string
	releaseVersion    string
	statusCode        *int
	affectedRoles     []string
	occurrenceCount   int64
	firstSeenAt       time.Time
	lastSeenAt        time.Time
}

// RecordErrorBatch persists a batch of error events using batched SQL statements:
// 1) deterministic FOR UPDATE lookup of existing group statuses for reopen detection;
// 2) a pre-aggregated, deterministically ordered batch UPSERT into observability_error_groups;
// 3) a single multi-row INSERT into observability_error_events for sampled occurrences.
func (r *ObservabilityRepository) RecordErrorBatch(ctx context.Context, inputs []RecordErrorInput) ([]RecordErrorResult, error) {
	if r == nil || r.pool == nil || len(inputs) == 0 {
		return nil, nil
	}
	if len(inputs) == 1 {
		res, err := r.RecordError(ctx, inputs[0])
		if err != nil {
			return nil, err
		}
		return []RecordErrorResult{res}, nil
	}

	fallbackNow := time.Now().UTC()
	groupByKey := make(map[string]*aggregatedErrorGroup, len(inputs))
	normalizedInputs := make([]RecordErrorInput, len(inputs))

	for i, in := range inputs {
		now := in.OccurredAt
		if now.IsZero() {
			now = fallbackNow
		}
		role := strings.TrimSpace(in.Role)
		if role == "" {
			role = "anonymous"
		}
		schoolID := strings.TrimSpace(in.SchoolID)

		in.OccurredAt = now
		in.Role = role
		in.SchoolID = schoolID
		normalizedInputs[i] = in

		key := schoolID + "\x00" + in.Fingerprint
		agg, exists := groupByKey[key]
		if !exists {
			agg = &aggregatedErrorGroup{
				key:               key,
				id:                auth.NewID("egrp", 12),
				schoolID:          schoolID,
				fingerprint:       in.Fingerprint,
				source:            in.Source,
				errorType:         in.ErrorType,
				normalizedMessage: in.NormalizedMessage,
				sampleMessage:     in.Message,
				sampleStack:       in.Stack,
				route:             in.Route,
				releaseVersion:    in.ReleaseVersion,
				statusCode:        in.HTTPStatus,
				affectedRoles:     []string{role},
				occurrenceCount:   1,
				firstSeenAt:       now,
				lastSeenAt:        now,
			}
			groupByKey[key] = agg
			continue
		}

		agg.occurrenceCount++
		if now.Before(agg.firstSeenAt) {
			agg.firstSeenAt = now
		}
		if !now.Before(agg.lastSeenAt) {
			agg.lastSeenAt = now
			agg.sampleMessage = in.Message
		}
		if in.Stack != "" {
			agg.sampleStack = in.Stack
		}
		if in.ReleaseVersion != "" {
			agg.releaseVersion = in.ReleaseVersion
		}
		if in.HTTPStatus != nil {
			agg.statusCode = in.HTTPStatus
		}
		if !slices.Contains(agg.affectedRoles, role) {
			agg.affectedRoles = append(agg.affectedRoles, role)
		}
	}

	// Deterministic sort by (school_id, fingerprint) avoids PostgreSQL row-lock deadlocks across concurrent batches.
	groups := make([]*aggregatedErrorGroup, 0, len(groupByKey))
	for _, g := range groupByKey {
		groups = append(groups, g)
	}
	slices.SortFunc(groups, func(a, b *aggregatedErrorGroup) int {
		if a.schoolID != b.schoolID {
			return strings.Compare(a.schoolID, b.schoolID)
		}
		return strings.Compare(a.fingerprint, b.fingerprint)
	})

	// 1. Batch UPSERT observability_error_groups
	var groupValues strings.Builder
	groupArgs := make([]any, 0, len(groups)*15)
	for i, g := range groups {
		if i > 0 {
			groupValues.WriteString(", ")
		}
		base := i*15 + 1
		fmt.Fprintf(&groupValues,
			"($%d, $%d, $%d, $%d, $%d, $%d, $%d, $%d, $%d, $%d, $%d, $%d::text[], $%d, $%d, $%d, $%d, $%d)",
			base, base+1, base+2, base+3, base+4, base+5,
			base+6, base+7, base+8, base+9, base+10,
			base+11, base+12, base+13, base+14, base+13, base+14,
		)
		groupArgs = append(groupArgs,
			g.id,
			g.schoolID,
			g.fingerprint,
			g.source,
			g.errorType,
			g.normalizedMessage,
			g.sampleMessage,
			g.sampleStack,
			g.route,
			g.releaseVersion,
			g.statusCode,
			g.affectedRoles,
			g.occurrenceCount,
			g.firstSeenAt,
			g.lastSeenAt,
		)
	}

	groupQuery := `
		INSERT INTO observability_error_groups (
			id, school_id, fingerprint, source, error_type, normalized_message,
			sample_message, sample_stack, route, release_version, status_code,
			affected_roles, occurrence_count, first_seen_at, last_seen_at, created_at, updated_at
		) VALUES ` + groupValues.String() + `
		ON CONFLICT (school_id, fingerprint) DO UPDATE SET
			occurrence_count = observability_error_groups.occurrence_count + EXCLUDED.occurrence_count,
			last_seen_at = GREATEST(observability_error_groups.last_seen_at, EXCLUDED.last_seen_at),
			updated_at = GREATEST(observability_error_groups.updated_at, EXCLUDED.updated_at),
			sample_message = EXCLUDED.sample_message,
			sample_stack = CASE WHEN EXCLUDED.sample_stack <> '' THEN EXCLUDED.sample_stack ELSE observability_error_groups.sample_stack END,
			release_version = CASE WHEN EXCLUDED.release_version <> '' THEN EXCLUDED.release_version ELSE observability_error_groups.release_version END,
			status_code = COALESCE(EXCLUDED.status_code, observability_error_groups.status_code),
			affected_roles = ARRAY(
				SELECT DISTINCT r
				FROM unnest(observability_error_groups.affected_roles || EXCLUDED.affected_roles) AS r
			),
			status = CASE
				WHEN observability_error_groups.status = 'resolved'
				 AND (
					observability_error_groups.resolved_in_release = ''
					OR EXCLUDED.release_version = ''
					OR EXCLUDED.release_version <> observability_error_groups.resolved_in_release
				 )
				THEN 'open'
				ELSE observability_error_groups.status
			END,
			resolved_at = CASE
				WHEN observability_error_groups.status = 'resolved'
				 AND (
					observability_error_groups.resolved_in_release = ''
					OR EXCLUDED.release_version = ''
					OR EXCLUDED.release_version <> observability_error_groups.resolved_in_release
				 )
				THEN NULL
				ELSE observability_error_groups.resolved_at
			END,
			resolved_by = CASE
				WHEN observability_error_groups.status = 'resolved'
				 AND (
					observability_error_groups.resolved_in_release = ''
					OR EXCLUDED.release_version = ''
					OR EXCLUDED.release_version <> observability_error_groups.resolved_in_release
				 )
				THEN ''
				ELSE observability_error_groups.resolved_by
			END,
			resolved_in_release = CASE
				WHEN observability_error_groups.status = 'resolved'
				 AND (
					observability_error_groups.resolved_in_release = ''
					OR EXCLUDED.release_version = ''
					OR EXCLUDED.release_version <> observability_error_groups.resolved_in_release
				 )
				THEN ''
				ELSE observability_error_groups.resolved_in_release
			END
		RETURNING school_id, fingerprint, id, (xmax = 0) AS is_new, status`

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Lock and read existing group statuses in deterministic (school_id, fingerprint) order
	// so reopened transitions (resolved -> open) are accurately anchored in PostgreSQL.
	var prevPairs strings.Builder
	prevArgs := make([]any, 0, len(groups)*2)
	for i, g := range groups {
		if i > 0 {
			prevPairs.WriteString(", ")
		}
		base := i*2 + 1
		fmt.Fprintf(&prevPairs, "($%d, $%d)", base, base+1)
		prevArgs = append(prevArgs, g.schoolID, g.fingerprint)
	}
	prevRows, err := tx.Query(ctx, `
		SELECT school_id, fingerprint, status
		FROM observability_error_groups
		WHERE (school_id, fingerprint) IN (`+prevPairs.String()+`)
		ORDER BY school_id, fingerprint
		FOR UPDATE
	`, prevArgs...)
	if err != nil {
		return nil, err
	}
	prevStatuses := make(map[string]string, len(groups))
	for prevRows.Next() {
		var sid, fp, st string
		if scanErr := prevRows.Scan(&sid, &fp, &st); scanErr != nil {
			prevRows.Close()
			return nil, scanErr
		}
		prevStatuses[sid+"\x00"+fp] = st
	}
	if err := prevRows.Err(); err != nil {
		prevRows.Close()
		return nil, err
	}
	prevRows.Close()

	rows, err := tx.Query(ctx, groupQuery, groupArgs...)
	if err != nil {
		return nil, err
	}
	resolvedByKey := make(map[string]RecordErrorResult, len(groups))
	for rows.Next() {
		var sid, fp, gid, postStatus string
		var isNew bool
		if scanErr := rows.Scan(&sid, &fp, &gid, &isNew, &postStatus); scanErr != nil {
			rows.Close()
			return nil, scanErr
		}
		key := sid + "\x00" + fp
		reopened := !isNew && prevStatuses[key] == ErrorGroupStatusResolved && postStatus == ErrorGroupStatusOpen
		resolvedByKey[key] = RecordErrorResult{
			GroupID:  gid,
			IsNew:    isNew,
			Reopened: reopened,
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	outResults := make([]RecordErrorResult, len(normalizedInputs))
	emittedTransition := make(map[string]bool, len(groups))
	var eventValues strings.Builder
	eventArgs := make([]any, 0, len(normalizedInputs)*15)
	sampledCount := 0

	for i, in := range normalizedInputs {
		key := in.SchoolID + "\x00" + in.Fingerprint
		res := resolvedByKey[key]
		if emittedTransition[key] {
			res.IsNew = false
			res.Reopened = false
		} else {
			emittedTransition[key] = true
		}
		outResults[i] = res
		gid := res.GroupID
		if !in.SampleEvent || gid == "" {
			continue
		}
		metaJSON := []byte("{}")
		if len(in.Metadata) > 0 {
			if encoded, mErr := json.Marshal(in.Metadata); mErr == nil {
				metaJSON = encoded
			}
		}
		if sampledCount > 0 {
			eventValues.WriteString(", ")
		}
		base := sampledCount*15 + 1
		fmt.Fprintf(&eventValues,
			"($%d, $%d, $%d, $%d, $%d, $%d, $%d, $%d, $%d, $%d, $%d, $%d, $%d, $%d::jsonb, $%d)",
			base, base+1, base+2, base+3, base+4, base+5, base+6,
			base+7, base+8, base+9, base+10, base+11, base+12, base+13, base+14,
		)
		eventArgs = append(eventArgs,
			auth.NewID("eevt", 12),
			in.SchoolID,
			gid,
			in.EventID,
			in.RequestID,
			in.Source,
			in.ErrorType,
			in.Message,
			in.Stack,
			in.Route,
			in.ReleaseVersion,
			in.Role,
			in.HTTPStatus,
			string(metaJSON),
			in.OccurredAt,
		)
		sampledCount++
	}

	// 2. Batch INSERT sampled observability_error_events within the same transaction
	if sampledCount > 0 {
		eventQuery := `
			INSERT INTO observability_error_events (
				id, school_id, group_id, event_id, request_id, source, error_type,
				message, stack, route, release_version, role, http_status, metadata, created_at
			) VALUES ` + eventValues.String()
		if _, err := tx.Exec(ctx, eventQuery, eventArgs...); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return outResults, nil
}

func buildErrorGroupWhere(filter ErrorGroupFilter) (string, []any) {
	where := make([]string, 0, 8)
	args := make([]any, 0, 10)
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}

	scope := strings.ToLower(strings.TrimSpace(filter.Scope))
	sid := strings.TrimSpace(filter.SchoolID)
	switch scope {
	case ErrorScopeSystem:
		where = append(where, "school_id = ''")
	case ErrorScopeAll:
		if sid != "" {
			where = append(where, "(school_id = "+addArg(sid)+" OR school_id = '')")
		}
		// Pure platform super-admin (sid == "") with scope="all" queries across all schools and system scope.
	default:
		if sid != "" {
			where = append(where, "school_id = "+addArg(sid))
		} else {
			// Fail-closed: school scope without a bound schoolID must never fall back to a full-table query.
			where = append(where, "1 = 0")
		}
	}

	if st := strings.ToLower(strings.TrimSpace(filter.Status)); st != "" && st != "all" {
		where = append(where, "status = "+addArg(st))
	}
	if s := strings.TrimSpace(filter.Source); s != "" {
		where = append(where, "source = "+addArg(s))
	}
	if rv := strings.TrimSpace(filter.ReleaseVersion); rv != "" {
		where = append(where, "release_version = "+addArg(rv))
	}
	if rt := strings.TrimSpace(filter.Route); rt != "" {
		where = append(where, "route ILIKE "+addArg("%"+rt+"%"))
	}
	if role := strings.TrimSpace(filter.Role); role != "" {
		where = append(where, "affected_roles @> ARRAY["+addArg(role)+"]::text[]")
	}
	if filter.From != nil {
		where = append(where, "last_seen_at >= "+addArg(*filter.From))
	}
	if filter.To != nil {
		where = append(where, "last_seen_at <= "+addArg(*filter.To))
	}

	if len(where) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(where, " AND "), args
}

func scanErrorGroupRow(scanner interface{ Scan(dest ...any) error }) (ObservabilityErrorGroup, error) {
	var g ObservabilityErrorGroup
	var firstSeen, lastSeen time.Time
	var resolvedAt *time.Time
	if err := scanner.Scan(
		&g.ID,
		&g.SchoolID,
		&g.Fingerprint,
		&g.Source,
		&g.ErrorType,
		&g.NormalizedMessage,
		&g.SampleMessage,
		&g.SampleStack,
		&g.Route,
		&g.ReleaseVersion,
		&g.StatusCode,
		&g.AffectedRoles,
		&g.OccurrenceCount,
		&g.Status,
		&resolvedAt,
		&g.ResolvedBy,
		&g.ResolvedInRelease,
		&firstSeen,
		&lastSeen,
	); err != nil {
		return ObservabilityErrorGroup{}, err
	}
	if g.AffectedRoles == nil {
		g.AffectedRoles = []string{}
	}
	if strings.TrimSpace(g.Status) == "" {
		g.Status = ErrorGroupStatusOpen
	}
	if resolvedAt != nil {
		g.ResolvedAt = FormatISO(*resolvedAt)
	}
	g.FirstSeenAt = FormatISO(firstSeen)
	g.LastSeenAt = FormatISO(lastSeen)
	return g, nil
}

func (r *ObservabilityRepository) ListErrorGroups(ctx context.Context, filter ErrorGroupFilter) ([]ObservabilityErrorGroup, int64, error) {
	if r == nil || r.pool == nil {
		return []ObservabilityErrorGroup{}, 0, nil
	}
	limit := filter.Limit
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	offset := max(filter.Offset, 0)

	whereSQL, args := buildErrorGroupWhere(filter)

	var total int64
	if err := r.pool.QueryRow(ctx, "SELECT COUNT(*) FROM observability_error_groups"+whereSQL, args...).Scan(&total); err != nil {
		return nil, 0, err
	}

	orderSQL := " ORDER BY last_seen_at DESC"
	if strings.EqualFold(strings.TrimSpace(filter.SortBy), "count") {
		orderSQL = " ORDER BY occurrence_count DESC, last_seen_at DESC"
	}

	args = append(args, limit, offset)
	limitPlaceholder := fmt.Sprintf("$%d", len(args)-1)
	offsetPlaceholder := fmt.Sprintf("$%d", len(args))
	query := `
		SELECT id, school_id, fingerprint, source, error_type, normalized_message,
		       sample_message, sample_stack, route, release_version, status_code,
		       affected_roles, occurrence_count, status, resolved_at, resolved_by,
		       resolved_in_release, first_seen_at, last_seen_at
		FROM observability_error_groups` + whereSQL + orderSQL +
		" LIMIT " + limitPlaceholder + " OFFSET " + offsetPlaceholder

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	groups := make([]ObservabilityErrorGroup, 0, limit)
	for rows.Next() {
		g, err := scanErrorGroupRow(rows)
		if err != nil {
			return nil, 0, err
		}
		groups = append(groups, g)
	}
	return groups, total, rows.Err()
}

func (r *ObservabilityRepository) SummarizeErrorGroups(ctx context.Context, filter ErrorGroupFilter) (ErrorGroupSummary, error) {
	if r == nil || r.pool == nil {
		return ErrorGroupSummary{}, nil
	}
	whereSQL, args := buildErrorGroupWhere(filter)
	latestWhereSQL := " WHERE release_version <> ''"
	if whereSQL != "" {
		latestWhereSQL = whereSQL + " AND release_version <> ''"
	}
	query := `
		SELECT
			COUNT(*)::bigint AS total_groups,
			COALESCE(SUM(occurrence_count), 0)::bigint AS total_occurrences,
			COUNT(*) FILTER (WHERE LOWER(source) IN ('frontend', 'client'))::bigint AS frontend_groups,
			COUNT(*) FILTER (WHERE source <> '' AND LOWER(source) NOT IN ('frontend', 'client'))::bigint AS backend_groups,
			COALESCE(
				(SELECT release_version FROM observability_error_groups` + latestWhereSQL + ` ORDER BY last_seen_at DESC LIMIT 1),
				''
			) AS latest_release
		FROM observability_error_groups` + whereSQL

	var summary ErrorGroupSummary
	if err := r.pool.QueryRow(ctx, query, args...).Scan(
		&summary.TotalGroups,
		&summary.TotalOccurrences,
		&summary.FrontendGroups,
		&summary.BackendGroups,
		&summary.LatestRelease,
	); err != nil {
		return ErrorGroupSummary{}, err
	}
	return summary, nil
}

func (r *ObservabilityRepository) GetErrorGroupByID(ctx context.Context, groupID string) (*ObservabilityErrorGroup, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	row := r.pool.QueryRow(ctx, `
		SELECT id, school_id, fingerprint, source, error_type, normalized_message,
		       sample_message, sample_stack, route, release_version, status_code,
		       affected_roles, occurrence_count, status, resolved_at, resolved_by,
		       resolved_in_release, first_seen_at, last_seen_at
		FROM observability_error_groups
		WHERE id = $1
	`, groupID)
	g, err := scanErrorGroupRow(row)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	return &g, nil
}

func (r *ObservabilityRepository) UpdateErrorGroupStatus(
	ctx context.Context,
	groupID, status, resolvedBy, resolvedInRelease string,
	resolvedAt *time.Time,
) (*ObservabilityErrorGroup, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	now := time.Now().UTC()
	row := r.pool.QueryRow(ctx, `
		UPDATE observability_error_groups
		SET status = $2,
		    resolved_at = $3,
		    resolved_by = $4,
		    resolved_in_release = $5,
		    updated_at = $6
		WHERE id = $1
		RETURNING id, school_id, fingerprint, source, error_type, normalized_message,
		          sample_message, sample_stack, route, release_version, status_code,
		          affected_roles, occurrence_count, status, resolved_at, resolved_by,
		          resolved_in_release, first_seen_at, last_seen_at
	`, groupID, status, resolvedAt, strings.TrimSpace(resolvedBy), strings.TrimSpace(resolvedInRelease), now)
	g, err := scanErrorGroupRow(row)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	return &g, nil
}

func (r *ObservabilityRepository) ListErrorEvents(ctx context.Context, filter ErrorEventFilter) ([]ObservabilityErrorEvent, int64, error) {
	if r == nil || r.pool == nil {
		return []ObservabilityErrorEvent{}, 0, nil
	}
	limit := filter.Limit
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	offset := max(filter.Offset, 0)

	where := make([]string, 0, 10)
	args := make([]any, 0, 12)
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}

	scope := strings.ToLower(strings.TrimSpace(filter.Scope))
	sid := strings.TrimSpace(filter.SchoolID)
	switch scope {
	case ErrorScopeSystem:
		where = append(where, "school_id = ''")
	case ErrorScopeAll:
		if sid != "" {
			where = append(where, "(school_id = "+addArg(sid)+" OR school_id = '')")
		}
		// Pure platform super-admin (sid == "") with scope="all" queries across all schools and system scope.
	default:
		if sid != "" {
			where = append(where, "school_id = "+addArg(sid))
		} else {
			// Fail-closed: school scope without a bound schoolID must never fall back to a full-table query.
			where = append(where, "1 = 0")
		}
	}

	if evID := strings.TrimSpace(filter.EventID); evID != "" {
		where = append(where, "event_id = "+addArg(evID))
	}
	if reqID := strings.TrimSpace(filter.RequestID); reqID != "" {
		where = append(where, "request_id = "+addArg(reqID))
	}
	if gid := strings.TrimSpace(filter.GroupID); gid != "" {
		where = append(where, "group_id = "+addArg(gid))
	}
	if s := strings.TrimSpace(filter.Source); s != "" {
		where = append(where, "source = "+addArg(s))
	}
	if rv := strings.TrimSpace(filter.ReleaseVersion); rv != "" {
		where = append(where, "release_version = "+addArg(rv))
	}
	if rt := strings.TrimSpace(filter.Route); rt != "" {
		where = append(where, "route ILIKE "+addArg("%"+rt+"%"))
	}
	if role := strings.TrimSpace(filter.Role); role != "" {
		where = append(where, "role = "+addArg(role))
	}
	if filter.From != nil {
		where = append(where, "created_at >= "+addArg(*filter.From))
	}
	if filter.To != nil {
		where = append(where, "created_at <= "+addArg(*filter.To))
	}

	whereSQL := ""
	if len(where) > 0 {
		whereSQL = " WHERE " + strings.Join(where, " AND ")
	}

	var total int64
	if err := r.pool.QueryRow(ctx, "SELECT COUNT(*) FROM observability_error_events"+whereSQL, args...).Scan(&total); err != nil {
		return nil, 0, err
	}

	limitPlaceholder := addArg(limit)
	offsetPlaceholder := addArg(offset)
	query := `
		SELECT id, school_id, group_id, event_id, request_id, source, error_type,
		       message, stack, route, release_version, role, http_status, metadata, created_at
		FROM observability_error_events` + whereSQL +
		" ORDER BY created_at DESC LIMIT " + limitPlaceholder + " OFFSET " + offsetPlaceholder

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	events := make([]ObservabilityErrorEvent, 0, limit)
	for rows.Next() {
		var ev ObservabilityErrorEvent
		var metaRaw []byte
		var createdAt time.Time
		if err := rows.Scan(
			&ev.ID,
			&ev.SchoolID,
			&ev.GroupID,
			&ev.EventID,
			&ev.RequestID,
			&ev.Source,
			&ev.ErrorType,
			&ev.Message,
			&ev.Stack,
			&ev.Route,
			&ev.ReleaseVersion,
			&ev.Role,
			&ev.HTTPStatus,
			&metaRaw,
			&createdAt,
		); err != nil {
			return nil, 0, err
		}
		if len(metaRaw) > 0 {
			var m map[string]any
			if json.Unmarshal(metaRaw, &m) == nil && len(m) > 0 {
				ev.Metadata = m
			}
		}
		ev.CreatedAt = FormatISO(createdAt)
		events = append(events, ev)
	}
	return events, total, rows.Err()
}

// CleanupExpired deletes expired error events and stale error groups in bounded batches
// respecting ctx deadline/cancellation so cleanup never holds long table locks while
// still digesting high-volume bursts within the configured time budget.
func (r *ObservabilityRepository) CleanupExpired(ctx context.Context, eventBefore, groupBefore time.Time, batchSize int) (CleanupResult, error) {
	if r == nil || r.pool == nil {
		return CleanupResult{}, nil
	}
	if batchSize <= 0 || batchSize > 5000 {
		batchSize = 500
	}

	var res CleanupResult
	maxBatches := r.cleanupMaxBatches
	if maxBatches <= 0 {
		maxBatches = 200
	}

	for range maxBatches {
		if ctx.Err() != nil {
			return res, ctx.Err()
		}
		tag, err := r.pool.Exec(ctx, `
			DELETE FROM observability_error_events
			WHERE id IN (
				SELECT id FROM observability_error_events
				WHERE created_at < $1
				ORDER BY created_at ASC
				LIMIT $2
			)
		`, eventBefore, batchSize)
		if err != nil {
			return res, err
		}
		deleted := tag.RowsAffected()
		res.DeletedEvents += deleted
		if deleted < int64(batchSize) {
			break
		}
	}

	for range maxBatches {
		if ctx.Err() != nil {
			return res, ctx.Err()
		}
		tag, err := r.pool.Exec(ctx, `
			DELETE FROM observability_error_groups
			WHERE id IN (
				SELECT id FROM observability_error_groups
				WHERE last_seen_at < $1
				ORDER BY last_seen_at ASC
				LIMIT $2
			)
		`, groupBefore, batchSize)
		if err != nil {
			return res, err
		}
		deleted := tag.RowsAffected()
		res.DeletedGroups += deleted
		if deleted < int64(batchSize) {
			break
		}
	}

	return res, nil
}
