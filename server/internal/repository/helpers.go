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
	TitleEn        string
	Body           string
	BodyEn         string
	TargetView     string
	TargetEntityID *string
	ChildStudentID *string
}

type userNotifPrefRow struct {
	enableGrade        int
	enableAssignment   int
	enableAnnouncement int
	enableAttendance   int
	enableMessage      int
	enableAgent        int
	quietStart         *string
	quietEnd           *string
}

func isCategoryEnabled(pref userNotifPrefRow, category string) bool {
	switch category {
	case "grade":
		return pref.enableGrade != 0
	case "assignment":
		return pref.enableAssignment != 0
	case "announcement":
		return pref.enableAnnouncement != 0
	case "attendance":
		return pref.enableAttendance != 0
	case "message":
		return pref.enableMessage != 0
	case "agent":
		return pref.enableAgent != 0
	default:
		return true
	}
}

// DispatchNotifications inserts notifications non-blockingly while honoring notification_preferences
// (including per-category switches and quiet hours silence windows).
func DispatchNotifications(ctx context.Context, pool *pgxpool.Pool, items []NotificationInput) {
	if pool == nil || len(items) == 0 {
		return
	}

	now := time.Now().UTC()
	prefCache := make(map[string]*userNotifPrefRow)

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

		pref, cached := prefCache[item.UserID]
		if !cached {
			var row userNotifPrefRow
			err := pool.QueryRow(
				ctx,
				`SELECT enable_grade_alerts, enable_assignment_alerts, enable_announcement_alerts,
				        enable_attendance_alerts, enable_message_alerts, enable_agent_alerts,
				        quiet_hours_start, quiet_hours_end
				 FROM notification_preferences WHERE user_id = $1 LIMIT 1`,
				item.UserID,
			).Scan(
				&row.enableGrade, &row.enableAssignment, &row.enableAnnouncement,
				&row.enableAttendance, &row.enableMessage, &row.enableAgent,
				&row.quietStart, &row.quietEnd,
			)
			if err == nil {
				pref = &row
			}
			prefCache[item.UserID] = pref
		}

		isSilent := 0
		if pref != nil {
			if !isCategoryEnabled(*pref, item.Category) {
				continue
			}
			if severity != "urgent" && pref.quietStart != nil && pref.quietEnd != nil {
				if IsWithinQuietHours(now, *pref.quietStart, *pref.quietEnd, DefaultSchoolTimezone) {
					isSilent = 1
				}
			}
		}

		if _, err := pool.Exec(
			ctx,
			`INSERT INTO notifications (
				id, school_id, user_id, role, category, severity,
				title, title_en, body, body_en, target_view, target_entity_id, child_student_id,
				is_read, is_silent, created_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 0, $14, NOW())`,
			auth.NewID("ntf", 12),
			item.SchoolID,
			item.UserID,
			item.Role,
			item.Category,
			severity,
			item.Title,
			item.TitleEn,
			item.Body,
			item.BodyEn,
			targetView,
			item.TargetEntityID,
			item.ChildStudentID,
			isSilent,
		); err != nil {
			log.Printf("[notifications] dispatch failed (user=%s category=%s): %v", item.UserID, item.Category, err)
		}
	}
}
