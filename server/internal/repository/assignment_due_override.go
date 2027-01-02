package repository

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// AssignmentDueOverrideRecord represents a per-student deadline override row in assignment_due_overrides.
type AssignmentDueOverrideRecord struct {
	ID               string
	AssignmentID     string
	StudentUserID    string
	ExtendedDueAt    time.Time
	WaiveLatePenalty bool
	Reason           string
	GrantedBy        string
	CreatedAt        time.Time
	UpdatedAt        time.Time
}

// GetAssignmentDueOverride fetches a single student's due date override for an assignment.
// Returns (nil, nil) if no override exists.
func (r *AssignmentRepository) GetAssignmentDueOverride(
	ctx context.Context,
	assignmentID string,
	studentUserID string,
) (*AssignmentDueOverrideRecord, error) {
	if r == nil || r.pool == nil || assignmentID == "" || studentUserID == "" {
		return nil, nil
	}
	var rec AssignmentDueOverrideRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, assignment_id, student_user_id, extended_due_at,
		        COALESCE(waive_late_penalty, TRUE), COALESCE(reason, ''),
		        granted_by, created_at, updated_at
		 FROM assignment_due_overrides
		 WHERE assignment_id = $1 AND student_user_id = $2
		 LIMIT 1`,
		assignmentID, studentUserID,
	).Scan(
		&rec.ID, &rec.AssignmentID, &rec.StudentUserID, &rec.ExtendedDueAt,
		&rec.WaiveLatePenalty, &rec.Reason,
		&rec.GrantedBy, &rec.CreatedAt, &rec.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &rec, nil
}

// ListAssignmentDueOverridesByAssignmentIDs returns a map[studentUserID]map[assignmentID]AssignmentDueOverrideRecord
// for all overrides belonging to any of the supplied assignment IDs.
func (r *AssignmentRepository) ListAssignmentDueOverridesByAssignmentIDs(
	ctx context.Context,
	assignmentIDs []string,
) (map[string]map[string]AssignmentDueOverrideRecord, error) {
	result := make(map[string]map[string]AssignmentDueOverrideRecord)
	if r == nil || r.pool == nil || len(assignmentIDs) == 0 {
		return result, nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, assignment_id, student_user_id, extended_due_at,
		        COALESCE(waive_late_penalty, TRUE), COALESCE(reason, ''),
		        granted_by, created_at, updated_at
		 FROM assignment_due_overrides
		 WHERE assignment_id = ANY($1)`,
		assignmentIDs,
	)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var rec AssignmentDueOverrideRecord
		if err := rows.Scan(
			&rec.ID, &rec.AssignmentID, &rec.StudentUserID, &rec.ExtendedDueAt,
			&rec.WaiveLatePenalty, &rec.Reason,
			&rec.GrantedBy, &rec.CreatedAt, &rec.UpdatedAt,
		); err != nil {
			continue
		}
		if result[rec.StudentUserID] == nil {
			result[rec.StudentUserID] = make(map[string]AssignmentDueOverrideRecord)
		}
		result[rec.StudentUserID][rec.AssignmentID] = rec
	}
	return result, rows.Err()
}
