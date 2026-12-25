package repository

import (
	"context"
	"log"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

const isoTimeLayout = "2006-01-02T15:04:05.000Z"

// FormatISO formats a time.Time in UTC ISO-8601 millisecond precision matching JS Date.toISOString().
func FormatISO(t time.Time) string {
	return t.UTC().Format(isoTimeLayout)
}

// FormatISOPtr formats a nullable *time.Time into a nullable ISO-8601 string pointer.
func FormatISOPtr(t *time.Time) *string {
	if t == nil {
		return nil
	}
	s := t.UTC().Format(isoTimeLayout)
	return &s
}

// RequirePool ensures the PostgreSQL connection pool is configured.
func RequirePool(pool *pgxpool.Pool) error {
	if pool == nil {
		return apierror.New(503, "DB_UNAVAILABLE", "Database connection is not configured")
	}
	return nil
}

// NotificationInput represents a persistent notification to dispatch non-blockingly.
type NotificationInput struct {
	SchoolID       string
	UserID         string
	Role           string
	Category       string
	Severity       string
	Title          string
	Body           string
	TargetView     string
	TargetEntityID *string
	ChildStudentID *string
}

const notificationBatchSize = 500

// DispatchNotifications inserts notifications non-blockingly while honoring notification_preferences.
func DispatchNotifications(ctx context.Context, pool *pgxpool.Pool, items []NotificationInput) {
	if pool == nil || len(items) == 0 {
		return
	}

	normalized := make([]NotificationInput, 0, len(items))
	attendanceUserSet := make(map[string]struct{})
	for _, item := range items {
		if item.UserID == "" || item.Title == "" {
			continue
		}
		if item.Severity == "" {
			item.Severity = "info"
		}
		if item.TargetView == "" {
			item.TargetView = "overview"
		}
		if item.Category == "attendance" {
			attendanceUserSet[item.UserID] = struct{}{}
		}
		normalized = append(normalized, item)
	}
	if len(normalized) == 0 {
		return
	}

	// Respect user notification preferences in a single batch query for attendance alerts.
	var disabledAttendanceUsers map[string]struct{}
	if len(attendanceUserSet) > 0 {
		attendanceUserIDs := make([]string, 0, len(attendanceUserSet))
		for uid := range attendanceUserSet {
			attendanceUserIDs = append(attendanceUserIDs, uid)
		}
		rows, err := pool.Query(
			ctx,
			`SELECT user_id FROM notification_preferences WHERE user_id = ANY($1) AND enable_attendance_alerts = 0`,
			attendanceUserIDs,
		)
		if err != nil {
			log.Printf("[notifications] preference batch lookup failed: %v", err)
		} else {
			disabledAttendanceUsers = make(map[string]struct{})
			for rows.Next() {
				var uid string
				if scanErr := rows.Scan(&uid); scanErr == nil {
					disabledAttendanceUsers[uid] = struct{}{}
				}
			}
			rows.Close()
		}
	}

	filtered := normalized
	if len(disabledAttendanceUsers) > 0 {
		filtered = make([]NotificationInput, 0, len(normalized))
		for _, item := range normalized {
			if item.Category == "attendance" {
				if _, disabled := disabledAttendanceUsers[item.UserID]; disabled {
					continue
				}
			}
			filtered = append(filtered, item)
		}
	}
	if len(filtered) == 0 {
		return
	}

	for start := 0; start < len(filtered); start += notificationBatchSize {
		end := start + notificationBatchSize
		if end > len(filtered) {
			end = len(filtered)
		}
		chunk := filtered[start:end]
		n := len(chunk)

		ids := make([]string, n)
		schoolIDs := make([]string, n)
		userIDs := make([]string, n)
		roles := make([]string, n)
		categories := make([]string, n)
		severities := make([]string, n)
		titles := make([]string, n)
		bodies := make([]string, n)
		targetViews := make([]string, n)
		targetEntityIDs := make([]*string, n)
		childStudentIDs := make([]*string, n)

		for i, item := range chunk {
			ids[i] = auth.NewID("ntf", 12)
			schoolIDs[i] = item.SchoolID
			userIDs[i] = item.UserID
			roles[i] = item.Role
			categories[i] = item.Category
			severities[i] = item.Severity
			titles[i] = item.Title
			bodies[i] = item.Body
			targetViews[i] = item.TargetView
			targetEntityIDs[i] = item.TargetEntityID
			childStudentIDs[i] = item.ChildStudentID
		}

		if _, err := pool.Exec(
			ctx,
			`INSERT INTO notifications (
				id, school_id, user_id, role, category, severity,
				title, body, target_view, target_entity_id, child_student_id, is_read, created_at
			)
			SELECT id, school_id, user_id, role, category, severity,
			       title, body, target_view, target_entity_id, child_student_id, 0, NOW()
			FROM UNNEST(
				$1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
				$7::text[], $8::text[], $9::text[], $10::text[], $11::text[]
			) AS t(id, school_id, user_id, role, category, severity, title, body, target_view, target_entity_id, child_student_id)`,
			ids, schoolIDs, userIDs, roles, categories, severities,
			titles, bodies, targetViews, targetEntityIDs, childStudentIDs,
		); err != nil {
			log.Printf("[notifications] batch dispatch failed (count=%d): %v", n, err)
		}
	}
}
