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

// DispatchNotifications inserts notifications non-blockingly while honoring notification_preferences.
func DispatchNotifications(ctx context.Context, pool *pgxpool.Pool, items []NotificationInput) {
	if pool == nil || len(items) == 0 {
		return
	}

	for _, item := range items {
		if item.UserID == "" || item.Title == "" {
			continue
		}
		severity := item.Severity
		if severity == "" {
			severity = "info"
		}
		targetView := item.TargetView
		if targetView == "" {
			targetView = "overview"
		}

		// Respect user notification preferences if configured for attendance alerts.
		if item.Category == "attendance" {
			var enabled int
			err := pool.QueryRow(
				ctx,
				`SELECT enable_attendance_alerts FROM notification_preferences WHERE user_id = $1 LIMIT 1`,
				item.UserID,
			).Scan(&enabled)
			if err == nil && enabled == 0 {
				continue
			}
		}

		if _, err := pool.Exec(
			ctx,
			`INSERT INTO notifications (
				id, school_id, user_id, role, category, severity,
				title, body, target_view, target_entity_id, child_student_id, is_read, created_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 0, NOW())`,
			auth.NewID("ntf", 12),
			item.SchoolID,
			item.UserID,
			item.Role,
			item.Category,
			severity,
			item.Title,
			item.Body,
			targetView,
			item.TargetEntityID,
			item.ChildStudentID,
		); err != nil {
			log.Printf("[notifications] dispatch failed (user=%s category=%s): %v", item.UserID, item.Category, err)
		}
	}
}
