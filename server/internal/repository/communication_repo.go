package repository

import (
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

// CommunicationRepository handles PostgreSQL persistence for notifications,
// announcements & receipts, home-school messaging, and parent overview/hub/reports.
type CommunicationRepository struct {
	pool *pgxpool.Pool
}

func NewCommunicationRepository(pool *pgxpool.Pool) *CommunicationRepository {
	return &CommunicationRepository{pool: pool}
}

func (r *CommunicationRepository) Pool() *pgxpool.Pool {
	return r.pool
}

// ==================== Notifications & Preferences ====================

type NotificationItem struct {
	ID             string  `json:"id"`
	SchoolID       string  `json:"schoolId"`
	UserID         string  `json:"userId"`
	Role           string  `json:"role"`
	Category       string  `json:"category"`
	Severity       string  `json:"severity"`
	Title          string  `json:"title"`
	TitleEn        string  `json:"titleEn"`
	Body           string  `json:"body"`
	BodyEn         string  `json:"bodyEn"`
	TargetView     string  `json:"targetView"`
	TargetEntityID *string `json:"targetEntityId"`
	ChildStudentID *string `json:"childStudentId"`
	IsRead         bool    `json:"isRead"`
	IsSilent       bool    `json:"isSilent"`
	ReadAt         *string `json:"readAt"`
	CreatedAt      string  `json:"createdAt"`
}

type NotificationListResponse struct {
	Notifications []NotificationItem `json:"notifications"`
	UnreadCount   int                `json:"unreadCount"`
	Total         int                `json:"total"`
}

type BadgeSummaryResponse struct {
	UnreadNotifications int            `json:"unreadNotifications"`
	UnreadMessages      int            `json:"unreadMessages"`
	UnreadAnnouncements int            `json:"unreadAnnouncements"`
	UnreadByChild       map[string]int `json:"unreadByChild"`
}

// GetBadgeSummary returns lightweight aggregate unread counts for global badge polling.
// It runs minimal role-scoped COUNT(*)/GROUP BY queries concurrently via errgroup without
// loading notification rows, announcement bodies, or teacher contact lists.
func (r *CommunicationRepository) GetBadgeSummary(
	ctx context.Context,
	user *auth.AuthUser,
	skipMessages bool,
) (BadgeSummaryResponse, error) {
	if err := RequirePool(r.pool); err != nil {
		return BadgeSummaryResponse{}, err
	}
	res := BadgeSummaryResponse{
		UnreadByChild: make(map[string]int),
	}
	if user == nil {
		return res, nil
	}

	var (
		unreadNotifications int
		unreadAnnouncements int
		unreadMessages      int
		unreadByChild       map[string]int
	)

	g, gctx := observability.SafeGroupWithContext(ctx, "comm_badge_summary")

	// 1. All roles: single lightweight COUNT(*) for unread non-silent notifications.
	g.Go(func() error {
		if err := r.pool.QueryRow(
			gctx,
			`SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND is_read = 0 AND is_silent = 0`,
			user.ID,
		).Scan(&unreadNotifications); err != nil {
			return apierror.Internal("Failed to count unread notifications")
		}
		return nil
	})

	switch user.Role {
	case "parent":
		// 2a. Parent: single lightweight COUNT(*) for unacknowledged announcements matching
		// ListAnnouncements' school, audience, and linked children's class scope (untruncated).
		g.Go(func() error {
			const query = `
				SELECT COUNT(*)
				FROM announcements a
				LEFT JOIN announcement_receipts ar
				  ON ar.announcement_id = a.id AND ar.user_id = $1
				WHERE a.school_id = $2
				  AND a.deleted_at IS NULL
				  AND (a.scheduled_publish_at IS NULL OR a.scheduled_publish_at <= NOW())
				  AND a.audience IN ('all', 'parents')
				  AND (
				    a.class_id IS NULL
				    OR a.class_id IN (
				      SELECT ce.class_id
				      FROM class_enrollments ce
				      JOIN parent_student_links psl ON psl.student_user_id = ce.student_user_id
				      WHERE psl.parent_user_id = $1
				    )
				  )
				  AND ar.acknowledged_at IS NULL`
			if err := r.pool.QueryRow(gctx, query, user.ID, user.SchoolID).Scan(&unreadAnnouncements); err != nil {
				return apierror.Internal("Failed to count unread announcements")
			}
			return nil
		})

		// 2b. Parent: reuse GetUnreadSummaryForParent when message badge polling is enabled.
		if !skipMessages {
			g.Go(func() error {
				summary, err := r.GetUnreadSummaryForParent(gctx, user.ID)
				if err != nil {
					return err
				}
				unreadMessages = summary.TotalUnread
				unreadByChild = summary.UnreadByChild
				return nil
			})
		}

	case "teacher":
		// 2c. Teacher: single COUNT(*) for unread home-school messages strictly scoped to
		// currently accessible classes and active parent-student links (matching ListTeacherThreads).
		if !skipMessages {
			g.Go(func() error {
				query := `
					SELECT COUNT(*)
					FROM home_school_messages m
					WHERE m.recipient_user_id = $1
					  AND m.read_at IS NULL
					  AND m.delivery_status = 'sent'
					  AND m.student_user_id IS NOT NULL
					  AND EXISTS (
					    SELECT 1
					    FROM parent_student_links psl
					    JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
					    WHERE psl.student_user_id = m.student_user_id
					      AND psl.parent_user_id = m.sender_user_id
					      AND ` + TeacherClassIDExistsPredicate("ce.class_id", "$1", "$2", false) + `
					  )`
				if err := r.pool.QueryRow(gctx, query, user.ID, user.SchoolID).Scan(&unreadMessages); err != nil {
					return apierror.Internal("Failed to count teacher unread messages")
				}
				return nil
			})
		}
	}

	if err := g.Wait(); err != nil {
		return BadgeSummaryResponse{}, err
	}

	res.UnreadNotifications = unreadNotifications
	res.UnreadAnnouncements = unreadAnnouncements
	res.UnreadMessages = unreadMessages
	if unreadByChild != nil {
		res.UnreadByChild = unreadByChild
	}
	return res, nil
}

type NotificationPreferences struct {
	UserID                   string  `json:"userId"`
	EnableGradeAlerts        bool    `json:"enableGradeAlerts"`
	GradeThreshold           int     `json:"gradeThreshold"`
	EnableAssignmentAlerts   bool    `json:"enableAssignmentAlerts"`
	EnableAnnouncementAlerts bool    `json:"enableAnnouncementAlerts"`
	EnableAttendanceAlerts   bool    `json:"enableAttendanceAlerts"`
	EnableMessageAlerts      bool    `json:"enableMessageAlerts"`
	EnableAgentAlerts        bool    `json:"enableAgentAlerts"`
	EnableWeeklyEmailSummary bool    `json:"enableWeeklyEmailSummary"`
	WeeklyEmailFrequency     string  `json:"weeklyEmailFrequency"`
	QuietHoursStart          *string `json:"quietHoursStart"`
	QuietHoursEnd            *string `json:"quietHoursEnd"`
	UpdatedAt                string  `json:"updatedAt"`
}

func DefaultNotificationPreferences(userID string) NotificationPreferences {
	return NotificationPreferences{
		UserID:                   userID,
		EnableGradeAlerts:        true,
		GradeThreshold:           75,
		EnableAssignmentAlerts:   true,
		EnableAnnouncementAlerts: true,
		EnableAttendanceAlerts:   true,
		EnableMessageAlerts:      true,
		EnableAgentAlerts:        true,
		EnableWeeklyEmailSummary: false,
		WeeklyEmailFrequency:     "off",
		QuietHoursStart:          nil,
		QuietHoursEnd:            nil,
		UpdatedAt:                FormatISO(time.Now().UTC()),
	}
}

const (
	notificationColumns = `id, school_id, user_id, role, category, severity, title, title_en, body, body_en,
		target_view, target_entity_id, child_student_id, is_read, is_silent, read_at, created_at`

	announcementBaseColumns = `a.id, a.class_id, gc.class_name, gc.class_name_en, a.author_user_id,
		a.title_zh, a.title_en, a.body_zh, a.body_en, a.audience, a.priority,
		u.display_name, u.display_name_en, a.published_at, a.is_pinned, COALESCE(a.allow_comments, TRUE),
		a.attachment_key, a.attachment_name, a.attachment_mime, a.updated_at, a.last_reminded_at,
		a.scheduled_publish_at`

	announcementWithAckBaseSelect = `
		SELECT ` + announcementBaseColumns + `,
		       ar.acknowledged_at
		FROM announcements a
		JOIN users u ON u.id = a.author_user_id
		LEFT JOIN grades_classes gc ON gc.id = a.class_id
		LEFT JOIN announcement_receipts ar ON ar.announcement_id = a.id AND ar.user_id = $1
	`
)

func scanNotificationItem(s rowScanner) (NotificationItem, error) {
	var (
		it          NotificationItem
		isReadInt   int
		isSilentInt int
		readAt      *time.Time
		createdAt   time.Time
	)
	if err := s.Scan(
		&it.ID, &it.SchoolID, &it.UserID, &it.Role, &it.Category, &it.Severity,
		&it.Title, &it.TitleEn, &it.Body, &it.BodyEn, &it.TargetView, &it.TargetEntityID, &it.ChildStudentID,
		&isReadInt, &isSilentInt, &readAt, &createdAt,
	); err != nil {
		return NotificationItem{}, err
	}
	it.IsRead = isReadInt == 1
	it.IsSilent = isSilentInt == 1
	it.ReadAt = FormatISOPtr(readAt)
	it.CreatedAt = FormatISO(createdAt)
	return it, nil
}

func scanAnnouncementItem(s rowScanner, includeAck bool) (AnnouncementItem, error) {
	var (
		it                 AnnouncementItem
		authorID           string
		pubAt              time.Time
		isPinnedInt        int
		updatedAt          *time.Time
		lastRemindedAt     *time.Time
		scheduledPublishAt *time.Time
		ackAt              *time.Time
	)
	dests := make([]any, 0, 23)
	dests = append(dests,
		&it.ID, &it.ClassID, &it.ClassName, &it.ClassNameEn, &authorID,
		&it.TitleZh, &it.TitleEn, &it.BodyZh, &it.BodyEn, &it.Audience, &it.Priority,
		&it.AuthorName, &it.AuthorNameEn, &pubAt, &isPinnedInt, &it.AllowComments,
		&it.AttachmentKey, &it.AttachmentName, &it.AttachmentMime, &updatedAt, &lastRemindedAt,
		&scheduledPublishAt,
	)
	if includeAck {
		dests = append(dests, &ackAt)
	}
	if err := s.Scan(dests...); err != nil {
		return AnnouncementItem{}, err
	}
	it.AuthorUserID = &authorID
	it.PublishedAt = FormatISO(pubAt)
	it.IsPinned = isPinnedInt == 1
	it.UpdatedAt = FormatISOPtr(updatedAt)
	it.LastRemindedAt = FormatISOPtr(lastRemindedAt)
	it.ScheduledPublishAt = FormatISOPtr(scheduledPublishAt)
	if scheduledPublishAt != nil && scheduledPublishAt.After(time.Now().UTC()) {
		it.IsScheduledPending = true
	}
	if includeAck {
		it.AcknowledgedByMe = ackAt != nil
		it.AcknowledgedAt = FormatISOPtr(ackAt)
	}
	return it, nil
}

func (r *CommunicationRepository) ListNotifications(
	ctx context.Context,
	userID string,
	unreadOnly bool,
	category string,
	limit, offset int,
) (NotificationListResponse, error) {
	if err := RequirePool(r.pool); err != nil {
		return NotificationListResponse{}, err
	}
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	if offset < 0 {
		offset = 0
	}

	conds := []string{"user_id = $1"}
	args := []any{userID}
	argIdx := 2
	if unreadOnly {
		conds = append(conds, "is_read = 0")
	}
	if category != "" {
		conds = append(conds, fmt.Sprintf("category = $%d", argIdx))
		args = append(args, category)
		argIdx++
	}
	whereClause := strings.Join(conds, " AND ")

	var total, unreadCount int
	if err := r.pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE `+whereClause, args...).Scan(&total); err != nil {
		return NotificationListResponse{}, apierror.Internal("Failed to count notifications")
	}
	if err := r.pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND is_read = 0 AND is_silent = 0`, userID).Scan(&unreadCount); err != nil {
		return NotificationListResponse{}, apierror.Internal("Failed to count unread notifications")
	}

	query := fmt.Sprintf(`
		SELECT %s
		FROM notifications
		WHERE %s
		ORDER BY created_at DESC, id DESC
		LIMIT $%d OFFSET $%d
	`, notificationColumns, whereClause, argIdx, argIdx+1)
	args = append(args, limit, offset)

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return NotificationListResponse{}, apierror.Internal("Failed to list notifications")
	}
	defer rows.Close()

	items := make([]NotificationItem, 0)
	for rows.Next() {
		it, err := scanNotificationItem(rows)
		if err != nil {
			return NotificationListResponse{}, apierror.Internal("Failed to scan notification")
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return NotificationListResponse{}, apierror.Internal("Failed to list notifications")
	}

	return NotificationListResponse{
		Notifications: items,
		UnreadCount:   unreadCount,
		Total:         total,
	}, nil
}

func (r *CommunicationRepository) MarkAllNotificationsRead(ctx context.Context, userID string) (int64, error) {
	if err := RequirePool(r.pool); err != nil {
		return 0, err
	}
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE notifications SET is_read = 1, read_at = NOW() WHERE user_id = $1 AND is_read = 0`,
		userID,
	)
	if err != nil {
		return 0, apierror.Internal("Failed to mark notifications read")
	}
	return tag.RowsAffected(), nil
}

func (r *CommunicationRepository) MarkNotificationRead(ctx context.Context, userID, notificationID string) (*NotificationItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	it, err := scanNotificationItem(r.pool.QueryRow(
		ctx,
		`UPDATE notifications
		 SET is_read = 1, read_at = COALESCE(read_at, NOW())
		 WHERE id = $1 AND user_id = $2
		 RETURNING `+notificationColumns,
		notificationID, userID,
	))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Notification not found")
		}
		return nil, apierror.Internal("Failed to mark notification read")
	}
	return &it, nil
}

func (r *CommunicationRepository) GetNotificationPreferences(ctx context.Context, userID string) (NotificationPreferences, error) {
	if err := RequirePool(r.pool); err != nil {
		return DefaultNotificationPreferences(userID), nil
	}
	var (
		pref      NotificationPreferences
		g, a, an  int
		at, m, ag int
		we        int
		updatedAt time.Time
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT user_id, enable_grade_alerts, grade_threshold, enable_assignment_alerts,
		        enable_announcement_alerts, enable_attendance_alerts, enable_message_alerts,
		        enable_agent_alerts, COALESCE(enable_weekly_email_summary, 0),
		        COALESCE(weekly_email_frequency, 'off'), quiet_hours_start, quiet_hours_end, updated_at
		 FROM notification_preferences
		 WHERE user_id = $1
		 LIMIT 1`,
		userID,
	).Scan(
		&pref.UserID, &g, &pref.GradeThreshold, &a, &an, &at, &m, &ag,
		&we, &pref.WeeklyEmailFrequency, &pref.QuietHoursStart, &pref.QuietHoursEnd, &updatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return DefaultNotificationPreferences(userID), nil
		}
		return NotificationPreferences{}, apierror.Internal("Failed to load notification preferences")
	}
	pref.EnableGradeAlerts = g == 1
	pref.EnableAssignmentAlerts = a == 1
	pref.EnableAnnouncementAlerts = an == 1
	pref.EnableAttendanceAlerts = at == 1
	pref.EnableMessageAlerts = m == 1
	pref.EnableAgentAlerts = ag == 1
	pref.EnableWeeklyEmailSummary = we == 1
	if pref.WeeklyEmailFrequency != "weekly" {
		pref.WeeklyEmailFrequency = "off"
	}
	if !pref.EnableWeeklyEmailSummary {
		pref.WeeklyEmailFrequency = "off"
	}
	pref.UpdatedAt = FormatISO(updatedAt)
	return pref, nil
}

func (r *CommunicationRepository) UpsertNotificationPreferences(ctx context.Context, pref NotificationPreferences) (NotificationPreferences, error) {
	if err := RequirePool(r.pool); err != nil {
		return NotificationPreferences{}, err
	}
	b2i := func(b bool) int {
		if b {
			return 1
		}
		return 0
	}
	freq := strings.ToLower(strings.TrimSpace(pref.WeeklyEmailFrequency))
	if !pref.EnableWeeklyEmailSummary || freq != "weekly" {
		freq = "off"
		pref.EnableWeeklyEmailSummary = false
	}
	pref.WeeklyEmailFrequency = freq

	now := time.Now().UTC()
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO notification_preferences (
		   user_id, enable_grade_alerts, grade_threshold, enable_assignment_alerts,
		   enable_announcement_alerts, enable_attendance_alerts, enable_message_alerts,
		   enable_agent_alerts, enable_weekly_email_summary, weekly_email_frequency,
		   quiet_hours_start, quiet_hours_end, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
		 ON CONFLICT (user_id) DO UPDATE SET
		   enable_grade_alerts = EXCLUDED.enable_grade_alerts,
		   grade_threshold = EXCLUDED.grade_threshold,
		   enable_assignment_alerts = EXCLUDED.enable_assignment_alerts,
		   enable_announcement_alerts = EXCLUDED.enable_announcement_alerts,
		   enable_attendance_alerts = EXCLUDED.enable_attendance_alerts,
		   enable_message_alerts = EXCLUDED.enable_message_alerts,
		   enable_agent_alerts = EXCLUDED.enable_agent_alerts,
		   enable_weekly_email_summary = EXCLUDED.enable_weekly_email_summary,
		   weekly_email_frequency = EXCLUDED.weekly_email_frequency,
		   quiet_hours_start = EXCLUDED.quiet_hours_start,
		   quiet_hours_end = EXCLUDED.quiet_hours_end,
		   updated_at = EXCLUDED.updated_at`,
		pref.UserID,
		b2i(pref.EnableGradeAlerts),
		pref.GradeThreshold,
		b2i(pref.EnableAssignmentAlerts),
		b2i(pref.EnableAnnouncementAlerts),
		b2i(pref.EnableAttendanceAlerts),
		b2i(pref.EnableMessageAlerts),
		b2i(pref.EnableAgentAlerts),
		b2i(pref.EnableWeeklyEmailSummary),
		pref.WeeklyEmailFrequency,
		pref.QuietHoursStart,
		pref.QuietHoursEnd,
		now,
	)
	if err != nil {
		return NotificationPreferences{}, apierror.Internal("Failed to save notification preferences")
	}
	pref.UpdatedAt = FormatISO(now)
	return pref, nil
}

// GetParentChildWeeklyEmailSubscription loads the per-child weekly email summary subscription.
// If no per-child override row exists yet, it falls back to the parent's account-level notification_preferences.
func (r *CommunicationRepository) GetParentChildWeeklyEmailSubscription(
	ctx context.Context,
	parentID, studentID string,
) (bool, string, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, "off", nil
	}
	pid := strings.TrimSpace(parentID)
	sid := strings.TrimSpace(studentID)
	if pid == "" || sid == "" {
		return false, "off", nil
	}
	var (
		enabledInt int
		freq       string
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT enable_weekly_email_summary, COALESCE(weekly_email_frequency, 'off')
		 FROM parent_child_weekly_email_subscriptions
		 WHERE parent_user_id = $1 AND student_user_id = $2
		 LIMIT 1`,
		pid, sid,
	).Scan(&enabledInt, &freq)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			prefs, pErr := r.GetNotificationPreferences(ctx, pid)
			if pErr != nil {
				return false, "off", pErr
			}
			enabled := prefs.EnableWeeklyEmailSummary && prefs.WeeklyEmailFrequency == "weekly"
			if enabled {
				return true, "weekly", nil
			}
			return false, "off", nil
		}
		return false, "off", apierror.Internal("Failed to load child weekly email subscription")
	}
	freq = strings.ToLower(strings.TrimSpace(freq))
	if enabledInt == 1 && freq == "weekly" {
		return true, "weekly", nil
	}
	return false, "off", nil
}

// UpsertParentChildWeeklyEmailSubscription persists a per-child weekly email summary preference.
func (r *CommunicationRepository) UpsertParentChildWeeklyEmailSubscription(
	ctx context.Context,
	parentID, studentID string,
	enabled bool,
	frequency string,
) (bool, string, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, "off", err
	}
	pid := strings.TrimSpace(parentID)
	sid := strings.TrimSpace(studentID)
	freq := strings.ToLower(strings.TrimSpace(frequency))
	enabledInt := 0
	if enabled && freq == "weekly" {
		enabledInt = 1
		freq = "weekly"
	} else {
		enabled = false
		freq = "off"
	}
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO parent_child_weekly_email_subscriptions (
		   parent_user_id, student_user_id, enable_weekly_email_summary, weekly_email_frequency, updated_at
		 ) VALUES ($1, $2, $3, $4, NOW())
		 ON CONFLICT (parent_user_id, student_user_id) DO UPDATE SET
		   enable_weekly_email_summary = EXCLUDED.enable_weekly_email_summary,
		   weekly_email_frequency = EXCLUDED.weekly_email_frequency,
		   updated_at = EXCLUDED.updated_at`,
		pid, sid, enabledInt, freq,
	)
	if err != nil {
		return false, "off", apierror.Internal("Failed to save child weekly email subscription")
	}
	return enabled, freq, nil
}

// SyncParentChildWeeklyEmailSubscriptions synchronizes all linked children for a parent when
// an account-level weekly email summary preference update is submitted without studentId.
func (r *CommunicationRepository) SyncParentChildWeeklyEmailSubscriptions(
	ctx context.Context,
	parentID string,
	enabled bool,
	frequency string,
) error {
	if err := RequirePool(r.pool); err != nil {
		return nil
	}
	pid := strings.TrimSpace(parentID)
	if pid == "" {
		return nil
	}
	freq := strings.ToLower(strings.TrimSpace(frequency))
	enabledInt := 0
	if enabled && freq == "weekly" {
		enabledInt = 1
		freq = "weekly"
	} else {
		freq = "off"
	}
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO parent_child_weekly_email_subscriptions (
		   parent_user_id, student_user_id, enable_weekly_email_summary, weekly_email_frequency, updated_at
		 )
		 SELECT psl.parent_user_id, psl.student_user_id, $2, $3, NOW()
		 FROM parent_student_links psl
		 WHERE psl.parent_user_id = $1
		 ON CONFLICT (parent_user_id, student_user_id) DO UPDATE SET
		   enable_weekly_email_summary = EXCLUDED.enable_weekly_email_summary,
		   weekly_email_frequency = EXCLUDED.weekly_email_frequency,
		   updated_at = EXCLUDED.updated_at`,
		pid, enabledInt, freq,
	)
	if err != nil {
		return apierror.Internal("Failed to sync child weekly email subscriptions")
	}
	return nil
}

// ==================== Announcements & Receipts ====================

type AnnouncementItem struct {
	ID                string  `json:"id"`
	ClassID           *string `json:"classId,omitempty"`
	ClassName         *string `json:"className,omitempty"`
	ClassNameEn       *string `json:"classNameEn,omitempty"`
	AuthorUserID      *string `json:"authorUserId,omitempty"`
	TitleZh           string  `json:"titleZh"`
	TitleEn           string  `json:"titleEn"`
	BodyZh            string  `json:"bodyZh"`
	BodyEn            string  `json:"bodyEn"`
	Audience          string  `json:"audience"`
	Priority          string  `json:"priority"`
	AuthorName        string  `json:"authorName"`
	AuthorNameEn      string  `json:"authorNameEn"`
	PublishedAt       string  `json:"publishedAt"`
	IsPinned          bool    `json:"isPinned"`
	AllowComments     bool    `json:"allowComments"`
	AttachmentKey     *string `json:"attachmentKey"`
	AttachmentName    *string `json:"attachmentName"`
	AttachmentMime    *string `json:"attachmentMime"`
	UpdatedAt         *string `json:"updatedAt"`
	LastRemindedAt    *string `json:"lastRemindedAt"`
	AcknowledgedByMe  bool    `json:"acknowledgedByMe"`
	AcknowledgedAt    *string `json:"acknowledgedAt"`
	AcknowledgedCount  *int                  `json:"acknowledgedCount,omitempty"`
	TargetParentCount  *int                  `json:"targetParentCount,omitempty"`
	ScheduledPublishAt *string               `json:"scheduledPublishAt,omitempty"`
	IsScheduledPending bool                  `json:"isScheduledPending,omitempty"`
	Form               *AnnouncementFormItem `json:"form,omitempty"`
}

type AnnouncementReceiptItem struct {
	ParentID       string   `json:"parentId"`
	ParentName     string   `json:"parentName"`
	ParentNameEn   string   `json:"parentNameEn"`
	StudentNames   []string `json:"studentNames"`
	Acknowledged   bool     `json:"acknowledged"`
	AcknowledgedAt *string  `json:"acknowledgedAt"`
	Source         string   `json:"source,omitempty"`
}

type AnnouncementReceiptsResponse struct {
	AnnouncementID        string                          `json:"announcementId"`
	TotalParents          int                             `json:"totalParents"`
	TargetParentCount     int                             `json:"targetParentCount"`
	AcknowledgedCount     int                             `json:"acknowledgedCount"`
	UnacknowledgedCnt     int                             `json:"unacknowledgedCount"`
	PublicReceiptCount    int                             `json:"publicReceiptCount"`
	TotalAcknowledgedCnt  int                             `json:"totalAcknowledgedCount"`
	Acknowledged          []AnnouncementReceiptItem       `json:"acknowledged"`
	Unacknowledged        []AnnouncementReceiptItem       `json:"unacknowledged"`
	PublicReceipts        []PublicAnnouncementReceiptItem `json:"publicReceipts"`
}

type AnnouncementRecord struct {
	ID             string
	SchoolID       string
	ClassID        *string
	AuthorUserID   string
	TitleZh        string
	TitleEn        string
	BodyZh         string
	BodyEn         string
	Audience       string
	Priority       string
	IsPinned       int
	AllowComments  bool
	AttachmentKey  *string
	AttachmentName *string
	AttachmentMime *string
	PublishedAt         time.Time
	UpdatedAt           *time.Time
	LastRemindedAt      *time.Time
	ScheduledPublishAt  *time.Time
	ScheduledNotifiedAt *time.Time
}

func (r *CommunicationRepository) GetAnnouncementByID(ctx context.Context, id string) (*AnnouncementRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var rec AnnouncementRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, class_id, author_user_id, title_zh, title_en, body_zh, body_en,
		        audience, priority, is_pinned, COALESCE(allow_comments, TRUE), attachment_key, attachment_name, attachment_mime,
		        published_at, updated_at, last_reminded_at, scheduled_publish_at, scheduled_notified_at
		 FROM announcements WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
		id,
	).Scan(
		&rec.ID, &rec.SchoolID, &rec.ClassID, &rec.AuthorUserID,
		&rec.TitleZh, &rec.TitleEn, &rec.BodyZh, &rec.BodyEn,
		&rec.Audience, &rec.Priority, &rec.IsPinned, &rec.AllowComments,
		&rec.AttachmentKey, &rec.AttachmentName, &rec.AttachmentMime,
		&rec.PublishedAt, &rec.UpdatedAt, &rec.LastRemindedAt,
		&rec.ScheduledPublishAt, &rec.ScheduledNotifiedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Announcement not found")
		}
		return nil, apierror.Internal("Failed to fetch announcement")
	}
	return &rec, nil
}

func (r *CommunicationRepository) ListAnnouncements(ctx context.Context, user *auth.AuthUser, classID string) ([]AnnouncementItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}

	var (
		query string
		args  []any
	)
	baseSelect := announcementWithAckBaseSelect

	if classID != "" {
		scheduledClause := ""
		if user.Role != "teacher" && user.Role != "admin" {
			scheduledClause = " AND (a.scheduled_publish_at IS NULL OR a.scheduled_publish_at <= NOW())"
		}
		query = baseSelect + `
			WHERE a.school_id = $2 AND a.deleted_at IS NULL` + scheduledClause + ` AND (a.class_id = $3 OR a.class_id IS NULL)
			ORDER BY a.is_pinned DESC, a.published_at DESC
			LIMIT 80`
		args = []any{user.ID, user.SchoolID, classID}
	} else {
		switch user.Role {
		case "admin":
			query = baseSelect + `
				WHERE a.school_id = $2 AND a.deleted_at IS NULL
				ORDER BY a.is_pinned DESC, a.published_at DESC
				LIMIT 80`
			args = []any{user.ID, user.SchoolID}
		case "teacher":
			query = baseSelect + `
				WHERE a.school_id = $2 AND a.deleted_at IS NULL AND (
				  a.class_id IS NULL
				  OR a.author_user_id = $1
				  OR ` + TeacherClassIDExistsPredicate("a.class_id", "$1", "$2", false) + `
				)
				ORDER BY a.is_pinned DESC, a.published_at DESC
				LIMIT 80`
			args = []any{user.ID, user.SchoolID}
		case "student":
			query = baseSelect + `
				WHERE a.school_id = $2
				  AND a.deleted_at IS NULL
				  AND (a.scheduled_publish_at IS NULL OR a.scheduled_publish_at <= NOW())
				  AND a.audience IN ('all', 'students')
				  AND (
				    a.class_id IS NULL
				    OR a.class_id IN (SELECT class_id FROM class_enrollments WHERE student_user_id = $1)
				  )
				ORDER BY a.is_pinned DESC, a.published_at DESC
				LIMIT 80`
			args = []any{user.ID, user.SchoolID}
		default: // parent
			query = baseSelect + `
				WHERE a.school_id = $2
				  AND a.deleted_at IS NULL
				  AND (a.scheduled_publish_at IS NULL OR a.scheduled_publish_at <= NOW())
				  AND a.audience IN ('all', 'parents')
				  AND (
				    a.class_id IS NULL
				    OR a.class_id IN (
				      SELECT ce.class_id
				      FROM class_enrollments ce
				      JOIN parent_student_links psl ON psl.student_user_id = ce.student_user_id
				      WHERE psl.parent_user_id = $1
				    )
				  )
				ORDER BY a.is_pinned DESC, a.published_at DESC
				LIMIT 80`
			args = []any{user.ID, user.SchoolID}
		}
	}

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("Failed to list announcements")
	}
	defer rows.Close()

	items := make([]AnnouncementItem, 0)
	for rows.Next() {
		it, err := scanAnnouncementItem(rows, true)
		if err != nil {
			return nil, apierror.Internal("Failed to scan announcement")
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to list announcements")
	}

	// For teachers/admins, enrich with acknowledgedCount
	if (user.Role == "teacher" || user.Role == "admin") && len(items) > 0 {
		ids := make([]string, len(items))
		for i, it := range items {
			ids[i] = it.ID
		}
		cntRows, err := r.pool.Query(
			ctx,
			`SELECT announcement_id, COUNT(*) FROM announcement_receipts WHERE announcement_id = ANY($1) GROUP BY announcement_id`,
			ids,
		)
		if err == nil {
			defer cntRows.Close()
			counts := make(map[string]int)
			for cntRows.Next() {
				var aid string
				var cnt int
				if cntRows.Scan(&aid, &cnt) == nil {
					counts[aid] = cnt
				}
			}
			for i := range items {
				c := counts[items[i].ID]
				items[i].AcknowledgedCount = &c
			}
		}
	}

	r.EnrichAnnouncementsWithForms(ctx, items, user.ID)
	return items, nil
}

// ListAnnouncementsForClasses returns school-wide (class_id IS NULL) and class-specific announcements
// matching the provided classIDs slice for a parent user, preventing cross-sibling announcement leakage.
func (r *CommunicationRepository) ListAnnouncementsForClasses(ctx context.Context, user *auth.AuthUser, classIDs []string) ([]AnnouncementItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}

	baseSelect := announcementWithAckBaseSelect

	var (
		query string
		args  []any
	)
	if len(classIDs) > 0 {
		query = baseSelect + `
			WHERE a.school_id = $2
			  AND a.deleted_at IS NULL
			  AND (a.scheduled_publish_at IS NULL OR a.scheduled_publish_at <= NOW())
			  AND a.audience IN ('all', 'parents')
			  AND (a.class_id IS NULL OR a.class_id = ANY($3))
			ORDER BY a.is_pinned DESC, a.published_at DESC
			LIMIT 80`
		args = []any{user.ID, user.SchoolID, classIDs}
	} else {
		query = baseSelect + `
			WHERE a.school_id = $2
			  AND a.deleted_at IS NULL
			  AND (a.scheduled_publish_at IS NULL OR a.scheduled_publish_at <= NOW())
			  AND a.audience IN ('all', 'parents')
			  AND a.class_id IS NULL
			ORDER BY a.is_pinned DESC, a.published_at DESC
			LIMIT 80`
		args = []any{user.ID, user.SchoolID}
	}

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("Failed to list class announcements")
	}
	defer rows.Close()

	items := make([]AnnouncementItem, 0)
	for rows.Next() {
		it, err := scanAnnouncementItem(rows, true)
		if err != nil {
			return nil, apierror.Internal("Failed to scan announcement")
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to list class announcements")
	}
	r.EnrichAnnouncementsWithForms(ctx, items, user.ID)
	return items, nil
}

func (r *CommunicationRepository) CreateAnnouncement(
	ctx context.Context,
	author *auth.AuthUser,
	classID *string,
	titleZh, titleEn, bodyZh, bodyEn, audience, priority string,
	allowComments bool,
	attachmentKey, attachmentName, attachmentMime *string,
	scheduledPublishAt *time.Time,
) (AnnouncementItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return AnnouncementItem{}, err
	}
	id := auth.NewID("ann", 10)
	now := time.Now().UTC()
	publishedAt := now
	isScheduledPending := false
	if scheduledPublishAt != nil && scheduledPublishAt.After(now) {
		publishedAt = scheduledPublishAt.UTC()
		isScheduledPending = true
	} else {
		scheduledPublishAt = nil
	}
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO announcements (
		   id, school_id, class_id, author_user_id, title_zh, title_en, body_zh, body_en,
		   audience, priority, published_at, is_pinned, allow_comments, attachment_key, attachment_name, attachment_mime,
		   scheduled_publish_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 0, $12, $13, $14, $15, $16)`,
		id, author.SchoolID, classID, author.ID, titleZh, titleEn, bodyZh, bodyEn,
		audience, priority, publishedAt, allowComments, attachmentKey, attachmentName, attachmentMime, scheduledPublishAt,
	)
	if err != nil {
		return AnnouncementItem{}, apierror.Internal("Failed to create announcement")
	}

	authorID := author.ID
	return AnnouncementItem{
		ID:                 id,
		ClassID:            classID,
		AuthorUserID:       &authorID,
		TitleZh:            titleZh,
		TitleEn:            titleEn,
		BodyZh:             bodyZh,
		BodyEn:             bodyEn,
		Audience:           audience,
		Priority:           priority,
		AuthorName:         author.DisplayName,
		AuthorNameEn:       author.DisplayNameEn,
		PublishedAt:        FormatISO(publishedAt),
		IsPinned:           false,
		AllowComments:      allowComments,
		AttachmentKey:      attachmentKey,
		AttachmentName:     attachmentName,
		AttachmentMime:     attachmentMime,
		ScheduledPublishAt: FormatISOPtr(scheduledPublishAt),
		IsScheduledPending: isScheduledPending,
	}, nil
}

func (r *CommunicationRepository) UpdateAnnouncement(
	ctx context.Context,
	id string,
	titleZh, titleEn, bodyZh, bodyEn, audience, priority string,
	allowComments bool,
	attachmentKey, attachmentName, attachmentMime *string,
	scheduledPublishAt *time.Time,
	updateSchedule bool,
) (*AnnouncementItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	var err error
	if updateSchedule {
		_, err = r.pool.Exec(
			ctx,
			`UPDATE announcements
			 SET title_zh = $1, title_en = $2, body_zh = $3, body_en = $4,
			     audience = $5, priority = $6, allow_comments = $7,
			     attachment_key = $8, attachment_name = $9, attachment_mime = $10,
			     scheduled_publish_at = $11,
			     published_at = COALESCE($11, $12),
			     updated_at = $12
			 WHERE id = $13 AND deleted_at IS NULL`,
			titleZh, titleEn, bodyZh, bodyEn, audience, priority, allowComments,
			attachmentKey, attachmentName, attachmentMime, scheduledPublishAt, now, id,
		)
	} else {
		_, err = r.pool.Exec(
			ctx,
			`UPDATE announcements
			 SET title_zh = $1, title_en = $2, body_zh = $3, body_en = $4,
			     audience = $5, priority = $6, allow_comments = $7,
			     attachment_key = $8, attachment_name = $9, attachment_mime = $10,
			     updated_at = $11
			 WHERE id = $12 AND deleted_at IS NULL`,
			titleZh, titleEn, bodyZh, bodyEn, audience, priority, allowComments,
			attachmentKey, attachmentName, attachmentMime, now, id,
		)
	}
	if err != nil {
		return nil, apierror.Internal("Failed to update announcement")
	}

	it, err := scanAnnouncementItem(r.pool.QueryRow(
		ctx,
		`SELECT `+announcementBaseColumns+`
		 FROM announcements a
		 JOIN users u ON u.id = a.author_user_id
		 LEFT JOIN grades_classes gc ON gc.id = a.class_id
		 WHERE a.id = $1 AND a.deleted_at IS NULL LIMIT 1`,
		id,
	), false)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Announcement not found")
		}
		return nil, apierror.Internal("Failed to scan announcement")
	}
	return &it, nil
}

func (r *CommunicationRepository) SetAnnouncementPinned(ctx context.Context, id string, isPinned bool) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	v := 0
	if isPinned {
		v = 1
	}
	_, err := r.pool.Exec(ctx, `UPDATE announcements SET is_pinned = $1 WHERE id = $2 AND deleted_at IS NULL`, v, id)
	if err != nil {
		return apierror.Internal("Failed to update pin status")
	}
	return nil
}

func (r *CommunicationRepository) DeleteAnnouncement(ctx context.Context, id, deletedBy string) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	var deletedByParam any
	if strings.TrimSpace(deletedBy) != "" {
		deletedByParam = strings.TrimSpace(deletedBy)
	}
	_, err := r.pool.Exec(ctx, `UPDATE announcements SET deleted_at = NOW(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL`, id, deletedByParam)
	if err != nil {
		return apierror.Internal("Failed to delete announcement")
	}
	return nil
}

func (r *CommunicationRepository) AcknowledgeAnnouncement(ctx context.Context, announcementID, userID string) (string, error) {
	if err := RequirePool(r.pool); err != nil {
		return "", err
	}
	now := time.Now().UTC()
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO announcement_receipts (announcement_id, user_id, acknowledged_at)
		 VALUES ($1, $2, $3)
		 ON CONFLICT (announcement_id, user_id) DO NOTHING`,
		announcementID, userID, now,
	)
	if err != nil {
		return "", apierror.Internal("Failed to record announcement receipt")
	}
	var ackAt time.Time
	err = r.pool.QueryRow(
		ctx,
		`SELECT acknowledged_at FROM announcement_receipts WHERE announcement_id = $1 AND user_id = $2 LIMIT 1`,
		announcementID, userID,
	).Scan(&ackAt)
	if err != nil {
		return FormatISO(now), nil
	}
	return FormatISO(ackAt), nil
}

func (r *CommunicationRepository) GetAnnouncementReceipts(ctx context.Context, ann *AnnouncementRecord) (AnnouncementReceiptsResponse, error) {
	if err := RequirePool(r.pool); err != nil {
		return AnnouncementReceiptsResponse{}, err
	}

	var (
		rows pgx.Rows
		err  error
	)
	if ann.ClassID != nil && *ann.ClassID != "" {
		rows, err = r.pool.Query(
			ctx,
			`SELECT p.id, p.display_name, p.display_name_en, s.display_name, ar.acknowledged_at
			 FROM class_enrollments ce
			 JOIN parent_student_links psl ON psl.student_user_id = ce.student_user_id
			 JOIN users p ON p.id = psl.parent_user_id
			 JOIN users s ON s.id = psl.student_user_id
			 LEFT JOIN announcement_receipts ar ON ar.announcement_id = $1 AND ar.user_id = p.id
			 WHERE ce.class_id = $2
			 ORDER BY p.display_name ASC`,
			ann.ID, *ann.ClassID,
		)
	} else {
		rows, err = r.pool.Query(
			ctx,
			`SELECT p.id, p.display_name, p.display_name_en, s.display_name, ar.acknowledged_at
			 FROM users p
			 LEFT JOIN parent_student_links psl ON psl.parent_user_id = p.id
			 LEFT JOIN users s ON s.id = psl.student_user_id
			 LEFT JOIN announcement_receipts ar ON ar.announcement_id = $1 AND ar.user_id = p.id
			 WHERE p.school_id = $2 AND p.role = 'parent' AND p.status = 'active'
			 ORDER BY p.display_name ASC`,
			ann.ID, ann.SchoolID,
		)
	}
	if err != nil {
		return AnnouncementReceiptsResponse{}, apierror.Internal("Failed to load announcement receipts")
	}
	defer rows.Close()

	parentMap := make(map[string]*AnnouncementReceiptItem)
	order := make([]string, 0)
	for rows.Next() {
		var (
			pid, pname, pnameEn string
			sname               *string
			ackAt               *time.Time
		)
		if err := rows.Scan(&pid, &pname, &pnameEn, &sname, &ackAt); err != nil {
			continue
		}
		item, exists := parentMap[pid]
		if !exists {
			item = &AnnouncementReceiptItem{
				ParentID:       pid,
				ParentName:     pname,
				ParentNameEn:   pnameEn,
				StudentNames:   make([]string, 0),
				Acknowledged:   ackAt != nil,
				AcknowledgedAt: FormatISOPtr(ackAt),
			}
			parentMap[pid] = item
			order = append(order, pid)
		}
		if sname != nil && *sname != "" {
			found := slices.Contains(item.StudentNames, *sname)
			if !found {
				item.StudentNames = append(item.StudentNames, *sname)
			}
		}
	}

	ackList := make([]AnnouncementReceiptItem, 0)
	unackList := make([]AnnouncementReceiptItem, 0)
	for _, pid := range order {
		it := *parentMap[pid]
		if it.Acknowledged {
			it.Source = "in_app"
			ackList = append(ackList, it)
		} else {
			unackList = append(unackList, it)
		}
	}

	publicReceipts := make([]PublicAnnouncementReceiptItem, 0)
	if pubRows, pubErr := r.pool.Query(
		ctx,
		`SELECT id, share_link_id, student_name, signer_note, confirmed_at
		 FROM public_announcement_receipts
		 WHERE announcement_id = $1
		 ORDER BY confirmed_at DESC`,
		ann.ID,
	); pubErr == nil {
		defer pubRows.Close()
		for pubRows.Next() {
			var (
				pr          PublicAnnouncementReceiptItem
				confirmedAt time.Time
			)
			if scanErr := pubRows.Scan(&pr.ID, &pr.ShareLinkID, &pr.StudentName, &pr.SignerNote, &confirmedAt); scanErr != nil {
				continue
			}
			pr.Source = "wechat_share"
			pr.ConfirmedAt = FormatISO(confirmedAt)
			publicReceipts = append(publicReceipts, pr)
		}
	}

	return AnnouncementReceiptsResponse{
		AnnouncementID:       ann.ID,
		TotalParents:         len(order),
		TargetParentCount:    len(order),
		AcknowledgedCount:    len(ackList),
		UnacknowledgedCnt:    len(unackList),
		PublicReceiptCount:   len(publicReceipts),
		TotalAcknowledgedCnt: len(ackList) + len(publicReceipts),
		Acknowledged:         ackList,
		Unacknowledged:       unackList,
		PublicReceipts:       publicReceipts,
	}, nil
}

const communicationBulkBatchSize = 500

type remindMessageColumns struct {
	ids          []string
	recipientIDs []string
}

func buildRemindMessageColumns(parentIDs []string) remindMessageColumns {
	n := len(parentIDs)
	ids := make([]string, n)
	recipientIDs := make([]string, n)
	for i, pid := range parentIDs {
		ids[i] = auth.NewID("msg", 10)
		recipientIDs[i] = pid
	}
	return remindMessageColumns{
		ids:          ids,
		recipientIDs: recipientIDs,
	}
}

func (r *CommunicationRepository) InsertRemindMessages(
	ctx context.Context,
	schoolID string,
	classID *string,
	senderID string,
	announcementID string,
	parentIDs []string,
	subject, body string,
	updateLastReminded bool,
) (string, error) {
	if err := RequirePool(r.pool); err != nil {
		return "", err
	}
	now := time.Now().UTC()
	if len(parentIDs) == 0 && !updateLastReminded {
		return FormatISO(now), nil
	}
	if err := WithTxInternal(ctx, r.pool, "Failed to begin remind transaction", "Failed to commit remind transaction", func(tx pgx.Tx) error {
		for start := 0; start < len(parentIDs); start += communicationBulkBatchSize {
			end := min(start+communicationBulkBatchSize, len(parentIDs))
			cols := buildRemindMessageColumns(parentIDs[start:end])
			if _, err := tx.Exec(
				ctx,
				`INSERT INTO home_school_messages
				   (id, school_id, class_id, sender_user_id, recipient_user_id, student_user_id, subject, body, created_at)
				 SELECT
				   t.id, $1::text, $2::text, $3::text, t.recipient_user_id, NULL, $4::text, $5::text, $6::timestamptz
				 FROM UNNEST($7::text[], $8::text[]) AS t(id, recipient_user_id)`,
				schoolID, classID, senderID, subject, body, now, cols.ids, cols.recipientIDs,
			); err != nil {
				return apierror.Internal("Failed to insert remind message")
			}
		}
		if updateLastReminded {
			if _, err := tx.Exec(ctx, `UPDATE announcements SET last_reminded_at = $1 WHERE id = $2`, now, announcementID); err != nil {
				return apierror.Internal("Failed to update last_reminded_at")
			}
		}
		return nil
	}); err != nil {
		return "", err
	}
	return FormatISO(now), nil
}

// ==================== Home-School Messaging ====================

type HomeSchoolContactTeacher struct {
	TeacherID          string   `json:"teacherId"`
	DisplayName        string   `json:"displayName"`
	DisplayNameEn      string   `json:"displayNameEn"`
	Email              string   `json:"email"`
	ClassID            string   `json:"classId"`
	ClassName          string   `json:"className"`
	ClassNameEn        string   `json:"classNameEn"`
	Subjects           []string `json:"subjects"`
	SubjectsEn         []string `json:"subjectsEn"`
	UnreadCount        int      `json:"unreadCount"`
	LastMessageAt      *string  `json:"lastMessageAt"`
	LastMessagePreview *string  `json:"lastMessagePreview"`
	QuietHoursStart    *string  `json:"quietHoursStart"`
	QuietHoursEnd      *string  `json:"quietHoursEnd"`
	InQuietHours       bool     `json:"inQuietHours"`
	NextAvailableAt    *string  `json:"nextAvailableAt"`
	EligibleClassIDs   []string `json:"-"`
}

type ParentThreadsResponse struct {
	ChildID     string                     `json:"childId"`
	Teachers    []HomeSchoolContactTeacher `json:"teachers"`
	TotalUnread int                        `json:"totalUnread"`
}

type HomeSchoolContactParent struct {
	ParentID           string  `json:"parentId"`
	ParentName         string  `json:"parentName"`
	ParentNameEn       string  `json:"parentNameEn"`
	ParentEmail        string  `json:"parentEmail"`
	Relationship       string  `json:"relationship"`
	StudentID          string  `json:"studentId"`
	StudentName        string  `json:"studentName"`
	StudentNameEn      string  `json:"studentNameEn"`
	ClassID            string  `json:"classId"`
	ClassName          string  `json:"className"`
	ClassNameEn        string  `json:"classNameEn"`
	UnreadCount        int     `json:"unreadCount"`
	LastMessageAt      *string `json:"lastMessageAt"`
	LastMessagePreview *string `json:"lastMessagePreview"`
}

type TeacherThreadsResponse struct {
	Contacts    []HomeSchoolContactParent `json:"contacts"`
	TotalUnread int                       `json:"totalUnread"`
}

type HomeSchoolThreadMessage struct {
	ID              string            `json:"id"`
	ClassID         *string           `json:"classId"`
	StudentUserID   *string           `json:"studentUserId"`
	SenderID        string            `json:"senderId"`
	SenderName      string            `json:"senderName"`
	SenderNameEn    string            `json:"senderNameEn"`
	SenderRole      string            `json:"senderRole"`
	RecipientID     string            `json:"recipientId"`
	RecipientName   string            `json:"recipientName"`
	RecipientNameEn string            `json:"recipientNameEn"`
	Subject         string            `json:"subject"`
	Body            string            `json:"body"`
	ReadAt          *string           `json:"readAt"`
	CreatedAt       string            `json:"createdAt"`
	AttachmentKey   *string           `json:"attachmentKey"`
	AttachmentName  *string           `json:"attachmentName"`
	AttachmentMime  *string           `json:"attachmentMime"`
	AttachmentSize  *int64            `json:"attachmentSize"`
	RecalledAt      *string           `json:"recalledAt"`
	RecalledBy      *string           `json:"recalledBy"`
	IsRecalled      bool              `json:"isRecalled"`
	Translations    map[string]string `json:"translations,omitempty"`
	ScheduledAt     *string           `json:"scheduledAt,omitempty"`
	DeliveryStatus  string            `json:"deliveryStatus"`
	DeliveredAt     *string           `json:"deliveredAt,omitempty"`
	CancelledAt     *string           `json:"cancelledAt,omitempty"`
}

const (
	MessageDeliveryStatusScheduled = "scheduled"
	MessageDeliveryStatusSent      = "sent"
	MessageDeliveryStatusCancelled = "cancelled"
)

const (
	DefaultThreadMessagesLimit = 50
	MaxThreadMessagesLimit     = 100
)

type ThreadMessagesCursor struct {
	CreatedAt time.Time
	ID        string
}

type ThreadMessagesQueryOptions struct {
	Limit  int
	Before *ThreadMessagesCursor
}

func EncodeThreadMessageCursor(createdAt time.Time, id string) string {
	payload := createdAt.UTC().Format(time.RFC3339Nano) + "|" + id
	return base64.RawURLEncoding.EncodeToString([]byte(payload))
}

func ParseThreadMessageCursor(raw string) (*ThreadMessagesCursor, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	decoded, err := base64.RawURLEncoding.DecodeString(trimmed)
	if err != nil {
		return nil, apierror.BadRequest("INVALID_CURSOR", "Invalid beforeCursor format")
	}
	parts := strings.SplitN(string(decoded), "|", 2)
	if len(parts) != 2 {
		return nil, apierror.BadRequest("INVALID_CURSOR", "Invalid beforeCursor payload")
	}
	ts, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(parts[0]))
	if err != nil {
		return nil, apierror.BadRequest("INVALID_CURSOR", "Invalid beforeCursor timestamp")
	}
	id := strings.TrimSpace(parts[1])
	if id == "" {
		return nil, apierror.BadRequest("INVALID_CURSOR", "Invalid beforeCursor message id")
	}
	return &ThreadMessagesCursor{
		CreatedAt: ts.UTC(),
		ID:        id,
	}, nil
}

func normalizeThreadMessagesLimit(limit int) int {
	if limit <= 0 {
		return DefaultThreadMessagesLimit
	}
	if limit > MaxThreadMessagesLimit {
		return MaxThreadMessagesLimit
	}
	return limit
}

type ThreadMessagesResponse struct {
	StudentID       string                    `json:"studentId"`
	CounterpartID   string                    `json:"counterpartId"`
	Messages        []HomeSchoolThreadMessage `json:"messages"`
	MarkedReadCount int64                     `json:"markedReadCount"`
	HasMore         bool                      `json:"hasMore"`
	NextCursor      *string                   `json:"nextCursor,omitempty"`
}

type ParentUnreadSummaryResponse struct {
	TotalUnread   int            `json:"totalUnread"`
	UnreadByChild map[string]int `json:"unreadByChild"`
}

func formatLatestMessagePreview(body string, attachName *string, attachMime *string, recalledAt *time.Time) *string {
	if recalledAt != nil {
		s := "[消息已撤回]"
		return &s
	}
	trimmed := strings.TrimSpace(body)
	if trimmed != "" {
		runes := []rune(trimmed)
		if len(runes) > 60 {
			s := string(runes[:60]) + "..."
			return &s
		}
		return &trimmed
	}
	if attachMime != nil && strings.HasPrefix(strings.ToLower(strings.TrimSpace(*attachMime)), "audio/") {
		s := "[语音消息]"
		return &s
	}
	if attachName != nil && *attachName != "" {
		s := "[附件] " + *attachName
		return &s
	}
	return nil
}

func (r *CommunicationRepository) GetUnreadSummaryForParent(ctx context.Context, parentID string) (ParentUnreadSummaryResponse, error) {
	if err := RequirePool(r.pool); err != nil {
		return ParentUnreadSummaryResponse{}, err
	}
	unreadByChild := make(map[string]int)
	rows, err := r.pool.Query(ctx, `SELECT student_user_id FROM parent_student_links WHERE parent_user_id = $1`, parentID)
	if err != nil {
		return ParentUnreadSummaryResponse{}, apierror.Internal("Failed to list linked children")
	}
	linkedIDs := make([]string, 0)
	for rows.Next() {
		var sid string
		if rows.Scan(&sid) == nil {
			linkedIDs = append(linkedIDs, sid)
			unreadByChild[sid] = 0
		}
	}
	rows.Close()
	if len(linkedIDs) == 0 {
		return ParentUnreadSummaryResponse{TotalUnread: 0, UnreadByChild: unreadByChild}, nil
	}

	cntRows, err := r.pool.Query(
		ctx,
		`SELECT student_user_id, COUNT(*)
		 FROM home_school_messages
		 WHERE recipient_user_id = $1 AND read_at IS NULL AND delivery_status = 'sent' AND student_user_id = ANY($2)
		 GROUP BY student_user_id`,
		parentID, linkedIDs,
	)
	if err != nil {
		return ParentUnreadSummaryResponse{}, apierror.Internal("Failed to aggregate unread messages")
	}
	defer cntRows.Close()

	total := 0
	for cntRows.Next() {
		var sid string
		var cnt int
		if cntRows.Scan(&sid, &cnt) == nil {
			unreadByChild[sid] = cnt
			total += cnt
		}
	}
	return ParentUnreadSummaryResponse{TotalUnread: total, UnreadByChild: unreadByChild}, nil
}

func (r *CommunicationRepository) GetEligibleTeachersForStudent(ctx context.Context, studentID string) ([]HomeSchoolContactTeacher, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	// Get student's enrolled classes
	classRows, err := r.pool.Query(
		ctx,
		`SELECT gc.id, gc.class_name, gc.class_name_en, gc.subject, gc.homeroom_teacher_id
		 FROM class_enrollments ce
		 JOIN grades_classes gc ON gc.id = ce.class_id
		 WHERE ce.student_user_id = $1`,
		studentID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to load student classes")
	}
	type clsInfo struct {
		id, name, nameEn, subject string
		homeroomID                *string
	}
	classes := make([]clsInfo, 0)
	classMap := make(map[string]clsInfo)
	classIDs := make([]string, 0)
	for classRows.Next() {
		var c clsInfo
		if classRows.Scan(&c.id, &c.name, &c.nameEn, &c.subject, &c.homeroomID) == nil {
			classes = append(classes, c)
			classMap[c.id] = c
			classIDs = append(classIDs, c.id)
		}
	}
	classRows.Close()
	if len(classIDs) == 0 {
		return make([]HomeSchoolContactTeacher, 0), nil
	}

	type tEntry struct {
		teacherID  string
		classID    string
		className  string
		classNameE string
		role       string
		classIDs   []string
		classIDSet map[string]struct{}
		subjSet    map[string]struct{}
		subjEnSet  map[string]struct{}
	}
	tMap := make(map[string]*tEntry)
	ensure := func(tid string, c clsInfo) *tEntry {
		if e, ok := tMap[tid]; ok {
			if c.id != "" {
				if _, exists := e.classIDSet[c.id]; !exists {
					e.classIDSet[c.id] = struct{}{}
					e.classIDs = append(e.classIDs, c.id)
				}
			}
			return e
		}
		e := &tEntry{
			teacherID:  tid,
			classID:    c.id,
			className:  c.name,
			classNameE: c.nameEn,
			classIDSet: make(map[string]struct{}),
			subjSet:    make(map[string]struct{}),
			subjEnSet:  make(map[string]struct{}),
		}
		if c.id != "" {
			e.classIDSet[c.id] = struct{}{}
			e.classIDs = append(e.classIDs, c.id)
		}
		tMap[tid] = e
		return e
	}

	for _, c := range classes {
		if c.homeroomID != nil && *c.homeroomID != "" {
			e := ensure(*c.homeroomID, c)
			if e.role == "" {
				e.role = ClassRoleHomeroom
			}
			if c.subject != "" {
				e.subjSet[c.subject] = struct{}{}
				e.subjEnSet[c.subject] = struct{}{}
			}
		}
	}

	// 将 class_teachers 协作者（含 subject_label 与 role）纳入家长可见教师集合，确保家校双向可见。
	ctRows, err := r.pool.Query(
		ctx,
		`SELECT class_id, teacher_user_id, role, COALESCE(subject_label, '')
		 FROM class_teachers
		 WHERE class_id = ANY($1)`,
		classIDs,
	)
	if err == nil {
		for ctRows.Next() {
			var cid, tid, role, subjectLabel string
			if ctRows.Scan(&cid, &tid, &role, &subjectLabel) == nil {
				if c, ok := classMap[cid]; ok && tid != "" {
					e := ensure(tid, c)
					if e.role == "" || role == ClassRoleHomeroom {
						e.role = role
					}
					if label := strings.TrimSpace(subjectLabel); label != "" {
						e.subjSet[label] = struct{}{}
						e.subjEnSet[label] = struct{}{}
					}
				}
			}
		}
		ctRows.Close()
	}

	cRows, err := r.pool.Query(
		ctx,
		`SELECT class_id, teacher_user_id, name_zh, name_en FROM subjects_courses WHERE class_id = ANY($1)`,
		classIDs,
	)
	if err == nil {
		for cRows.Next() {
			var cid, tid, nzh, nen string
			if cRows.Scan(&cid, &tid, &nzh, &nen) == nil {
				if c, ok := classMap[cid]; ok {
					e := ensure(tid, c)
					if e.role == "" {
						e.role = ClassRoleSubjectTeacher
					}
					if nzh != "" {
						e.subjSet[nzh] = struct{}{}
					}
					if nen != "" {
						e.subjEnSet[nen] = struct{}{}
					} else if nzh != "" {
						e.subjEnSet[nzh] = struct{}{}
					}
				}
			}
		}
		cRows.Close()
	}

	if len(tMap) == 0 {
		return make([]HomeSchoolContactTeacher, 0), nil
	}
	tIDs := make([]string, 0, len(tMap))
	for tid := range tMap {
		tIDs = append(tIDs, tid)
	}

	uRows, err := r.pool.Query(
		ctx,
		`SELECT u.id, u.display_name, u.display_name_en, u.email,
		        np.quiet_hours_start, np.quiet_hours_end
		 FROM users u
		 LEFT JOIN notification_preferences np ON np.user_id = u.id
		 WHERE u.id = ANY($1) AND u.role IN ('teacher', 'admin')`,
		tIDs,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to load teacher details")
	}
	defer uRows.Close()

	now := time.Now().UTC()
	res := make([]HomeSchoolContactTeacher, 0)
	for uRows.Next() {
		var uid, dn, dne, email string
		var qStart, qEnd *string
		if uRows.Scan(&uid, &dn, &dne, &email, &qStart, &qEnd) != nil {
			continue
		}
		e := tMap[uid]
		subjs := make([]string, 0, len(e.subjSet))
		for s := range e.subjSet {
			subjs = append(subjs, s)
		}
		subjsEn := make([]string, 0, len(e.subjEnSet))
		for s := range e.subjEnSet {
			subjsEn = append(subjsEn, s)
		}
		if len(subjs) == 0 && e.role != "" {
			switch e.role {
			case ClassRoleHomeroom:
				subjs = append(subjs, "班主任")
				subjsEn = append(subjsEn, "Homeroom Teacher")
			case ClassRoleAssistant:
				subjs = append(subjs, "助教")
				subjsEn = append(subjsEn, "Teaching Assistant")
			case ClassRoleSubjectTeacher:
				subjs = append(subjs, "任课教师")
				subjsEn = append(subjsEn, "Subject Teacher")
			}
		}
		normStart, normEnd, inQuiet, nextAvail := EvaluateQuietHoursStatus(now, qStart, qEnd, DefaultSchoolTimezone)
		res = append(res, HomeSchoolContactTeacher{
			TeacherID:        uid,
			DisplayName:      dn,
			DisplayNameEn:    dne,
			Email:            email,
			ClassID:          e.classID,
			ClassName:        e.className,
			ClassNameEn:      e.classNameE,
			Subjects:         subjs,
			SubjectsEn:       subjsEn,
			QuietHoursStart:  normStart,
			QuietHoursEnd:    normEnd,
			InQuietHours:     inQuiet,
			NextAvailableAt:  nextAvail,
			EligibleClassIDs: e.classIDs,
		})
	}
	return res, nil
}

func (r *CommunicationRepository) ListParentThreads(ctx context.Context, parentID, studentID string) (ParentThreadsResponse, error) {
	teachers, err := r.GetEligibleTeachersForStudent(ctx, studentID)
	if err != nil {
		return ParentThreadsResponse{}, err
	}
	if len(teachers) == 0 {
		return ParentThreadsResponse{ChildID: studentID, Teachers: make([]HomeSchoolContactTeacher, 0), TotalUnread: 0}, nil
	}

	type latestMsg struct {
		body           string
		attachName     *string
		attachMime     *string
		recalledAt     *time.Time
		createdAt      time.Time
		deliveryStatus string
	}

	var (
		unreadByTeacher = make(map[string]int)
		latestByTeacher = make(map[string]latestMsg)
	)

	g, gctx := observability.SafeGroupWithContext(ctx, "comm_parent_threads")

	g.Go(func() error {
		localUnread := make(map[string]int)
		uRows, err := r.pool.Query(
			gctx,
			`SELECT sender_user_id, COUNT(*)
			 FROM home_school_messages
			 WHERE student_user_id = $1 AND recipient_user_id = $2 AND read_at IS NULL AND delivery_status = 'sent'
			 GROUP BY sender_user_id`,
			studentID, parentID,
		)
		if err == nil {
			for uRows.Next() {
				var tid string
				var cnt int
				if uRows.Scan(&tid, &cnt) == nil {
					localUnread[tid] = cnt
				}
			}
			uRows.Close()
		}
		unreadByTeacher = localUnread
		return nil
	})

	g.Go(func() error {
		localLatest := make(map[string]latestMsg)
		lRows, err := r.pool.Query(
			gctx,
			`WITH ranked AS (
			   SELECT
			     CASE WHEN sender_user_id = $1 THEN recipient_user_id ELSE sender_user_id END AS teacher_id,
			     body, attachment_name, attachment_mime, recalled_at, created_at, delivery_status,
			     ROW_NUMBER() OVER (
			       PARTITION BY CASE WHEN sender_user_id = $1 THEN recipient_user_id ELSE sender_user_id END
			       ORDER BY created_at DESC, id DESC
			     ) AS rn
			   FROM home_school_messages
			   WHERE student_user_id = $2
			     AND (sender_user_id = $1 OR recipient_user_id = $1)
			     AND (delivery_status = 'sent' OR (sender_user_id = $1 AND delivery_status = 'scheduled'))
			 )
			 SELECT teacher_id, body, attachment_name, attachment_mime, recalled_at, created_at, delivery_status
			 FROM ranked WHERE rn = 1`,
			parentID, studentID,
		)
		if err == nil {
			for lRows.Next() {
				var tid string
				var lm latestMsg
				if lRows.Scan(&tid, &lm.body, &lm.attachName, &lm.attachMime, &lm.recalledAt, &lm.createdAt, &lm.deliveryStatus) == nil {
					localLatest[tid] = lm
				}
			}
			lRows.Close()
		}
		latestByTeacher = localLatest
		return nil
	})

	_ = g.Wait()

	totalUnread := 0
	for i := range teachers {
		t := &teachers[i]
		t.UnreadCount = unreadByTeacher[t.TeacherID]
		totalUnread += t.UnreadCount
		if lm, ok := latestByTeacher[t.TeacherID]; ok {
			iso := FormatISO(lm.createdAt)
			t.LastMessageAt = &iso
			preview := formatLatestMessagePreview(lm.body, lm.attachName, lm.attachMime, lm.recalledAt)
			if preview != nil && lm.deliveryStatus == MessageDeliveryStatusScheduled {
				prefixed := "[定时] " + *preview
				preview = &prefixed
			}
			t.LastMessagePreview = preview
		}
	}

	slices.SortFunc(teachers, func(a, b HomeSchoolContactTeacher) int {
		if c := cmp.Compare(b.UnreadCount, a.UnreadCount); c != 0 {
			return c
		}
		if a.LastMessageAt != nil && b.LastMessageAt != nil {
			return cmp.Compare(*b.LastMessageAt, *a.LastMessageAt)
		}
		if a.LastMessageAt != nil {
			return -1
		}
		if b.LastMessageAt != nil {
			return 1
		}
		return cmp.Compare(a.DisplayName, b.DisplayName)
	})

	return ParentThreadsResponse{ChildID: studentID, Teachers: teachers, TotalUnread: totalUnread}, nil
}

// SortAndFilterTeacherContacts sorts teacher-parent contacts with unread threads pinned first
// (by unreadCount desc, then lastMessageAt desc, then studentName asc) and optionally filters
// to contacts with unreadCount > 0 while preserving totalUnread across all contacts.
func SortAndFilterTeacherContacts(contacts []HomeSchoolContactParent, unreadOnly bool) ([]HomeSchoolContactParent, int) {
	totalUnread := 0
	for _, c := range contacts {
		if c.UnreadCount > 0 {
			totalUnread += c.UnreadCount
		}
	}

	out := make([]HomeSchoolContactParent, 0, len(contacts))
	for _, c := range contacts {
		if unreadOnly && c.UnreadCount <= 0 {
			continue
		}
		out = append(out, c)
	}

	slices.SortFunc(out, func(a, b HomeSchoolContactParent) int {
		aUnread := a.UnreadCount > 0
		bUnread := b.UnreadCount > 0
		if aUnread != bUnread {
			if aUnread {
				return -1
			}
			return 1
		}
		if c := cmp.Compare(b.UnreadCount, a.UnreadCount); c != 0 {
			return c
		}
		if a.LastMessageAt != nil && b.LastMessageAt != nil {
			if c := cmp.Compare(*b.LastMessageAt, *a.LastMessageAt); c != 0 {
				return c
			}
		} else if a.LastMessageAt != nil {
			return -1
		} else if b.LastMessageAt != nil {
			return 1
		}
		if c := cmp.Compare(a.StudentName, b.StudentName); c != 0 {
			return c
		}
		return cmp.Compare(a.ParentName, b.ParentName)
	})

	return out, totalUnread
}

func (r *CommunicationRepository) ListTeacherThreads(ctx context.Context, teacher *auth.AuthUser, classFilter string, unreadOnly ...bool) (TeacherThreadsResponse, error) {
	if err := RequirePool(r.pool); err != nil {
		return TeacherThreadsResponse{}, err
	}

	accessibleIDs, err := NewClassAccessScope(r.pool).ListAccessibleClassIDs(ctx, teacher, false)
	if err != nil {
		return TeacherThreadsResponse{}, apierror.Internal("Failed to load teacher classes")
	}
	classIDs := make([]string, 0, len(accessibleIDs))
	for _, cid := range accessibleIDs {
		if classFilter == "" || cid == classFilter {
			classIDs = append(classIDs, cid)
		}
	}
	if len(classIDs) == 0 {
		return TeacherThreadsResponse{Contacts: make([]HomeSchoolContactParent, 0), TotalUnread: 0}, nil
	}

	// Fetch parent-student-class pairs
	pRows, err := r.pool.Query(
		ctx,
		`SELECT DISTINCT p.id, p.display_name, p.display_name_en, p.email, psl.relationship,
		                 s.id, s.display_name, s.display_name_en,
		                 gc.id, gc.class_name, gc.class_name_en
		 FROM class_enrollments ce
		 JOIN grades_classes gc ON gc.id = ce.class_id
		 JOIN parent_student_links psl ON psl.student_user_id = ce.student_user_id
		 JOIN users p ON p.id = psl.parent_user_id
		 JOIN users s ON s.id = psl.student_user_id
		 WHERE ce.class_id = ANY($1)
		 ORDER BY s.display_name ASC, p.display_name ASC`,
		classIDs,
	)
	if err != nil {
		return TeacherThreadsResponse{}, apierror.Internal("Failed to load parent contacts")
	}
	contacts := make([]HomeSchoolContactParent, 0)
	seen := make(map[string]struct{})
	for pRows.Next() {
		var t HomeSchoolContactParent
		if pRows.Scan(
			&t.ParentID, &t.ParentName, &t.ParentNameEn, &t.ParentEmail, &t.Relationship,
			&t.StudentID, &t.StudentName, &t.StudentNameEn,
			&t.ClassID, &t.ClassName, &t.ClassNameEn,
		) == nil {
			key := t.StudentID + ":" + t.ParentID
			if _, ok := seen[key]; !ok {
				seen[key] = struct{}{}
				contacts = append(contacts, t)
			}
		}
	}
	pRows.Close()
	if len(contacts) == 0 {
		return TeacherThreadsResponse{Contacts: contacts, TotalUnread: 0}, nil
	}

	type latestMsg struct {
		body       string
		attachName *string
		attachMime *string
		recalledAt *time.Time
		createdAt  time.Time
	}

	var (
		unreadMap = make(map[string]int)
		latestMap = make(map[string]latestMsg)
	)

	g, gctx := observability.SafeGroupWithContext(ctx, "comm_teacher_threads")

	g.Go(func() error {
		localUnread := make(map[string]int)
		uRows, err := r.pool.Query(
			gctx,
			`SELECT student_user_id, sender_user_id, COUNT(*)
			 FROM home_school_messages
			 WHERE recipient_user_id = $1 AND read_at IS NULL AND delivery_status = 'sent' AND student_user_id IS NOT NULL
			 GROUP BY student_user_id, sender_user_id`,
			teacher.ID,
		)
		if err == nil {
			for uRows.Next() {
				var sid, pid string
				var cnt int
				if uRows.Scan(&sid, &pid, &cnt) == nil {
					localUnread[sid+":"+pid] = cnt
				}
			}
			uRows.Close()
		}
		unreadMap = localUnread
		return nil
	})

	g.Go(func() error {
		localLatest := make(map[string]latestMsg)
		lRows, err := r.pool.Query(
			gctx,
			`WITH ranked AS (
			   SELECT
			     student_user_id,
			     CASE WHEN sender_user_id = $1 THEN recipient_user_id ELSE sender_user_id END AS parent_id,
			     body, attachment_name, attachment_mime, recalled_at, created_at,
			     ROW_NUMBER() OVER (
			       PARTITION BY student_user_id, CASE WHEN sender_user_id = $1 THEN recipient_user_id ELSE sender_user_id END
			       ORDER BY created_at DESC, id DESC
			     ) AS rn
			   FROM home_school_messages
			   WHERE school_id = $2
			     AND delivery_status = 'sent'
			     AND student_user_id IS NOT NULL
			     AND (sender_user_id = $1 OR recipient_user_id = $1)
			 )
			 SELECT student_user_id, parent_id, body, attachment_name, attachment_mime, recalled_at, created_at
			 FROM ranked WHERE rn = 1`,
			teacher.ID, teacher.SchoolID,
		)
		if err == nil {
			for lRows.Next() {
				var sid, pid string
				var lm latestMsg
				if lRows.Scan(&sid, &pid, &lm.body, &lm.attachName, &lm.attachMime, &lm.recalledAt, &lm.createdAt) == nil {
					localLatest[sid+":"+pid] = lm
				}
			}
			lRows.Close()
		}
		latestMap = localLatest
		return nil
	})

	_ = g.Wait()

	for i := range contacts {
		key := contacts[i].StudentID + ":" + contacts[i].ParentID
		contacts[i].UnreadCount = unreadMap[key]
		if lm, ok := latestMap[key]; ok {
			iso := FormatISO(lm.createdAt)
			contacts[i].LastMessageAt = &iso
			contacts[i].LastMessagePreview = formatLatestMessagePreview(lm.body, lm.attachName, lm.attachMime, lm.recalledAt)
		}
	}

	onlyUnread := len(unreadOnly) > 0 && unreadOnly[0]
	sortedContacts, totalUnread := SortAndFilterTeacherContacts(contacts, onlyUnread)

	return TeacherThreadsResponse{Contacts: sortedContacts, TotalUnread: totalUnread}, nil
}

type threadMessageRows interface {
	Next() bool
	Scan(dest ...any) error
	Err() error
}

func buildThreadMessagesQuery(studentID, viewerID, counterpartID string, limit int, before *ThreadMessagesCursor) (string, []any) {
	fetchLimit := limit + 1
	if before != nil {
		return `SELECT m.id, m.class_id, m.student_user_id, m.sender_user_id, m.recipient_user_id,
		        m.subject, m.body, m.read_at, m.created_at,
		        m.attachment_key, m.attachment_name, m.attachment_mime, m.attachment_size,
		        m.recalled_at, m.recalled_by, m.translations_json,
		        m.scheduled_at, m.delivery_status, m.delivered_at, m.cancelled_at,
		        su.display_name, su.display_name_en, su.role,
		        ru.display_name, ru.display_name_en
		 FROM home_school_messages m
		 JOIN users su ON su.id = m.sender_user_id
		 JOIN users ru ON ru.id = m.recipient_user_id
		 WHERE m.student_user_id = $1
		   AND ((m.sender_user_id = $2 AND m.recipient_user_id = $3)
		     OR (m.sender_user_id = $3 AND m.recipient_user_id = $2))
		   AND (m.delivery_status = 'sent' OR (m.sender_user_id = $2 AND m.delivery_status = 'scheduled'))
		   AND (m.created_at, m.id) < ($4, $5)
		 ORDER BY m.created_at DESC, m.id DESC
		 LIMIT $6`,
			[]any{studentID, viewerID, counterpartID, before.CreatedAt.UTC(), before.ID, fetchLimit}
	}
	return `SELECT m.id, m.class_id, m.student_user_id, m.sender_user_id, m.recipient_user_id,
		        m.subject, m.body, m.read_at, m.created_at,
		        m.attachment_key, m.attachment_name, m.attachment_mime, m.attachment_size,
		        m.recalled_at, m.recalled_by, m.translations_json,
		        m.scheduled_at, m.delivery_status, m.delivered_at, m.cancelled_at,
		        su.display_name, su.display_name_en, su.role,
		        ru.display_name, ru.display_name_en
		 FROM home_school_messages m
		 JOIN users su ON su.id = m.sender_user_id
		 JOIN users ru ON ru.id = m.recipient_user_id
		 WHERE m.student_user_id = $1
		   AND ((m.sender_user_id = $2 AND m.recipient_user_id = $3)
		     OR (m.sender_user_id = $3 AND m.recipient_user_id = $2))
		   AND (m.delivery_status = 'sent' OR (m.sender_user_id = $2 AND m.delivery_status = 'scheduled'))
		 ORDER BY m.created_at DESC, m.id DESC
		 LIMIT $4`,
		[]any{studentID, viewerID, counterpartID, fetchLimit}
}

func scanThreadMessagesPage(rows threadMessageRows, limit int, unmarshalTranslations func([]byte, any) error) ([]HomeSchoolThreadMessage, bool, *string, error) {
	if unmarshalTranslations == nil {
		unmarshalTranslations = json.Unmarshal
	}
	msgs := make([]HomeSchoolThreadMessage, 0, min(limit, DefaultThreadMessagesLimit))
	var (
		hasMore         bool
		oldestCreatedAt time.Time
		oldestID        string
	)
	for rows.Next() {
		if len(msgs) >= limit {
			hasMore = true
			break
		}
		var (
			m           HomeSchoolThreadMessage
			readAt      *time.Time
			createdAt   time.Time
			recalledAt  *time.Time
			transJSON   *string
			scheduledAt *time.Time
			deliveredAt *time.Time
			cancelledAt *time.Time
		)
		if err := rows.Scan(
			&m.ID, &m.ClassID, &m.StudentUserID, &m.SenderID, &m.RecipientID,
			&m.Subject, &m.Body, &readAt, &createdAt,
			&m.AttachmentKey, &m.AttachmentName, &m.AttachmentMime, &m.AttachmentSize,
			&recalledAt, &m.RecalledBy, &transJSON,
			&scheduledAt, &m.DeliveryStatus, &deliveredAt, &cancelledAt,
			&m.SenderName, &m.SenderNameEn, &m.SenderRole,
			&m.RecipientName, &m.RecipientNameEn,
		); err != nil {
			return nil, false, nil, apierror.Internal("Failed to scan thread message")
		}
		m.ReadAt = FormatISOPtr(readAt)
		m.CreatedAt = FormatISO(createdAt)
		m.RecalledAt = FormatISOPtr(recalledAt)
		m.IsRecalled = recalledAt != nil
		m.ScheduledAt = FormatISOPtr(scheduledAt)
		m.DeliveredAt = FormatISOPtr(deliveredAt)
		m.CancelledAt = FormatISOPtr(cancelledAt)
		if m.DeliveryStatus == "" {
			m.DeliveryStatus = MessageDeliveryStatusSent
		}
		if m.IsRecalled {
			m.Subject = ""
			m.Body = ""
			m.AttachmentKey = nil
			m.AttachmentName = nil
			m.AttachmentMime = nil
			m.AttachmentSize = nil
		} else if transJSON != nil && *transJSON != "" {
			var tr map[string]string
			if unmarshalTranslations([]byte(*transJSON), &tr) == nil {
				m.Translations = tr
			}
		}
		oldestCreatedAt = createdAt
		oldestID = m.ID
		msgs = append(msgs, m)
	}
	if err := rows.Err(); err != nil {
		return nil, false, nil, apierror.Internal("Failed to iterate thread messages")
	}

	// Reverse in-place from DESC query order to chronological ASC order for API response compatibility.
	slices.Reverse(msgs)

	var nextCursor *string
	if hasMore && len(msgs) > 0 {
		cursor := EncodeThreadMessageCursor(oldestCreatedAt, oldestID)
		nextCursor = &cursor
	}
	return msgs, hasMore, nextCursor, nil
}

func (r *CommunicationRepository) FetchAndMarkThreadMessages(
	ctx context.Context,
	viewerID, counterpartID, studentID string,
	opts ...ThreadMessagesQueryOptions,
) (ThreadMessagesResponse, error) {
	if err := RequirePool(r.pool); err != nil {
		return ThreadMessagesResponse{}, err
	}

	var opt ThreadMessagesQueryOptions
	if len(opts) > 0 {
		opt = opts[0]
	}
	limit := normalizeThreadMessagesLimit(opt.Limit)

	var markedReadCount int64
	if opt.Before == nil {
		tag, err := r.pool.Exec(
			ctx,
			`UPDATE home_school_messages
			 SET read_at = NOW()
			 WHERE student_user_id = $1
			   AND sender_user_id = $2
			   AND recipient_user_id = $3
			   AND read_at IS NULL
			   AND delivery_status = 'sent'`,
			studentID, counterpartID, viewerID,
		)
		if err != nil {
			return ThreadMessagesResponse{}, apierror.Internal("Failed to mark thread messages read")
		}
		markedReadCount = tag.RowsAffected()
	}

	query, args := buildThreadMessagesQuery(studentID, viewerID, counterpartID, limit, opt.Before)
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return ThreadMessagesResponse{}, apierror.Internal("Failed to load thread messages")
	}
	defer rows.Close()

	msgs, hasMore, nextCursor, err := scanThreadMessagesPage(rows, limit, json.Unmarshal)
	if err != nil {
		return ThreadMessagesResponse{}, err
	}

	return ThreadMessagesResponse{
		StudentID:       studentID,
		CounterpartID:   counterpartID,
		Messages:        msgs,
		MarkedReadCount: markedReadCount,
		HasMore:         hasMore,
		NextCursor:      nextCursor,
	}, nil
}

func (r *CommunicationRepository) InsertMessage(
	ctx context.Context,
	sender *auth.AuthUser,
	classID, studentID *string,
	recipientID, subject, body string,
	attachKey, attachName, attachMime *string,
	attachSize *int64,
) (HomeSchoolThreadMessage, error) {
	return r.InsertMessageWithSchedule(
		ctx, sender, classID, studentID, recipientID, subject, body,
		attachKey, attachName, attachMime, attachSize, nil,
	)
}

func (r *CommunicationRepository) InsertMessageWithSchedule(
	ctx context.Context,
	sender *auth.AuthUser,
	classID, studentID *string,
	recipientID, subject, body string,
	attachKey, attachName, attachMime *string,
	attachSize *int64,
	scheduledAt *time.Time,
) (HomeSchoolThreadMessage, error) {
	if err := RequirePool(r.pool); err != nil {
		return HomeSchoolThreadMessage{}, err
	}
	var recName, recNameEn string
	err := r.pool.QueryRow(
		ctx,
		`SELECT display_name, display_name_en FROM users WHERE id = $1 LIMIT 1`,
		recipientID,
	).Scan(&recName, &recNameEn)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return HomeSchoolThreadMessage{}, apierror.NotFound("NOT_FOUND", "Recipient user not found")
		}
		return HomeSchoolThreadMessage{}, apierror.Internal("Failed to look up recipient")
	}

	id := auth.NewID("msg", 12)
	now := time.Now().UTC()
	deliveryStatus := MessageDeliveryStatusSent
	var (
		schedPtr     *time.Time
		deliveredPtr *time.Time
	)
	if scheduledAt != nil {
		tUTC := scheduledAt.UTC()
		schedPtr = &tUTC
		deliveryStatus = MessageDeliveryStatusScheduled
	} else {
		deliveredPtr = &now
	}

	_, err = r.pool.Exec(
		ctx,
		`INSERT INTO home_school_messages (
		   id, school_id, class_id, sender_user_id, recipient_user_id,
		   student_user_id, subject, body, read_at, created_at,
		   attachment_key, attachment_name, attachment_mime, attachment_size,
		   scheduled_at, delivery_status, delivered_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, $9, $10, $11, $12, $13, $14, $15, $16)`,
		id, sender.SchoolID, classID, sender.ID, recipientID,
		studentID, subject, body, now,
		attachKey, attachName, attachMime, attachSize,
		schedPtr, deliveryStatus, deliveredPtr,
	)
	if err != nil {
		return HomeSchoolThreadMessage{}, apierror.Internal("Failed to send message")
	}

	return HomeSchoolThreadMessage{
		ID:              id,
		ClassID:         classID,
		StudentUserID:   studentID,
		SenderID:        sender.ID,
		SenderName:      sender.DisplayName,
		SenderNameEn:    sender.DisplayNameEn,
		SenderRole:      sender.Role,
		RecipientID:     recipientID,
		RecipientName:   recName,
		RecipientNameEn: recNameEn,
		Subject:         subject,
		Body:            body,
		ReadAt:          nil,
		CreatedAt:       FormatISO(now),
		AttachmentKey:   attachKey,
		AttachmentName:  attachName,
		AttachmentMime:  attachMime,
		AttachmentSize:  attachSize,
		RecalledAt:      nil,
		RecalledBy:      nil,
		IsRecalled:      false,
		Translations:    map[string]string{},
		ScheduledAt:     FormatISOPtr(schedPtr),
		DeliveryStatus:  deliveryStatus,
		DeliveredAt:     FormatISOPtr(deliveredPtr),
		CancelledAt:     nil,
	}, nil
}

// CancelScheduledMessage atomically cancels a pending scheduled message belonging to the given parent and thread.
func (r *CommunicationRepository) CancelScheduledMessage(
	ctx context.Context,
	schoolID, parentID, studentID, teacherID, messageID string,
) (string, string, error) {
	if err := RequirePool(r.pool); err != nil {
		return "", "", err
	}
	now := time.Now().UTC()
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE home_school_messages
		 SET delivery_status = 'cancelled', cancelled_at = $1
		 WHERE id = $2
		   AND school_id = $3
		   AND sender_user_id = $4
		   AND recipient_user_id = $5
		   AND student_user_id = $6
		   AND delivery_status = 'scheduled'`,
		now, messageID, schoolID, parentID, teacherID, studentID,
	)
	if err != nil {
		return "", "", apierror.Internal("Failed to cancel scheduled message")
	}
	if tag.RowsAffected() == 1 {
		return messageID, FormatISO(now), nil
	}
	return "", "", r.diagnoseScheduledMessageMutationFailure(ctx, schoolID, parentID, studentID, teacherID, messageID)
}

// SendScheduledMessageNow atomically transitions a pending scheduled message to 'sent'
// so it becomes immediately visible to the recipient teacher.
func (r *CommunicationRepository) SendScheduledMessageNow(
	ctx context.Context,
	schoolID, parentID, studentID, teacherID, messageID string,
) (HomeSchoolThreadMessage, error) {
	if err := RequirePool(r.pool); err != nil {
		return HomeSchoolThreadMessage{}, err
	}
	now := time.Now().UTC()
	var (
		msg         HomeSchoolThreadMessage
		readAt      *time.Time
		createdAt   time.Time
		recalledAt  *time.Time
		transJSON   *string
		scheduledAt *time.Time
		deliveredAt *time.Time
		cancelledAt *time.Time
	)
	err := r.pool.QueryRow(
		ctx,
		`WITH updated AS (
		   UPDATE home_school_messages
		   SET delivery_status = 'sent',
		       scheduled_at = NULL,
		       delivered_at = $1,
		       created_at = $1
		   WHERE id = $2
		     AND school_id = $3
		     AND sender_user_id = $4
		     AND recipient_user_id = $5
		     AND student_user_id = $6
		     AND delivery_status = 'scheduled'
		   RETURNING id, class_id, student_user_id, sender_user_id, recipient_user_id,
		             subject, body, read_at, created_at,
		             attachment_key, attachment_name, attachment_mime, attachment_size,
		             recalled_at, recalled_by, translations_json,
		             scheduled_at, delivery_status, delivered_at, cancelled_at
		 )
		 SELECT u.id, u.class_id, u.student_user_id, u.sender_user_id, u.recipient_user_id,
		        u.subject, u.body, u.read_at, u.created_at,
		        u.attachment_key, u.attachment_name, u.attachment_mime, u.attachment_size,
		        u.recalled_at, u.recalled_by, u.translations_json,
		        u.scheduled_at, u.delivery_status, u.delivered_at, u.cancelled_at,
		        su.display_name, su.display_name_en, su.role,
		        ru.display_name, ru.display_name_en
		 FROM updated u
		 JOIN users su ON su.id = u.sender_user_id
		 JOIN users ru ON ru.id = u.recipient_user_id`,
		now, messageID, schoolID, parentID, teacherID, studentID,
	).Scan(
		&msg.ID, &msg.ClassID, &msg.StudentUserID, &msg.SenderID, &msg.RecipientID,
		&msg.Subject, &msg.Body, &readAt, &createdAt,
		&msg.AttachmentKey, &msg.AttachmentName, &msg.AttachmentMime, &msg.AttachmentSize,
		&recalledAt, &msg.RecalledBy, &transJSON,
		&scheduledAt, &msg.DeliveryStatus, &deliveredAt, &cancelledAt,
		&msg.SenderName, &msg.SenderNameEn, &msg.SenderRole,
		&msg.RecipientName, &msg.RecipientNameEn,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return HomeSchoolThreadMessage{}, r.diagnoseScheduledMessageMutationFailure(ctx, schoolID, parentID, studentID, teacherID, messageID)
		}
		return HomeSchoolThreadMessage{}, apierror.Internal("Failed to send scheduled message immediately")
	}
	msg.ReadAt = FormatISOPtr(readAt)
	msg.CreatedAt = FormatISO(createdAt)
	msg.RecalledAt = FormatISOPtr(recalledAt)
	msg.IsRecalled = recalledAt != nil
	msg.ScheduledAt = FormatISOPtr(scheduledAt)
	msg.DeliveredAt = FormatISOPtr(deliveredAt)
	msg.CancelledAt = FormatISOPtr(cancelledAt)
	msg.Translations = map[string]string{}
	if transJSON != nil && *transJSON != "" {
		var tr map[string]string
		if json.Unmarshal([]byte(*transJSON), &tr) == nil {
			msg.Translations = tr
		}
	}
	return msg, nil
}

func (r *CommunicationRepository) diagnoseScheduledMessageMutationFailure(
	ctx context.Context,
	schoolID, parentID, studentID, teacherID, messageID string,
) error {
	var (
		dbSchoolID     string
		dbSenderID     string
		dbRecipientID  string
		dbStudentID    *string
		deliveryStatus string
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT school_id, sender_user_id, recipient_user_id, student_user_id, delivery_status
		 FROM home_school_messages
		 WHERE id = $1 LIMIT 1`,
		messageID,
	).Scan(&dbSchoolID, &dbSenderID, &dbRecipientID, &dbStudentID, &deliveryStatus)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound("NOT_FOUND", "Message not found")
		}
		return apierror.Internal("Failed to inspect scheduled message")
	}
	if dbSchoolID != schoolID || dbSenderID != parentID || dbRecipientID != teacherID || dbStudentID == nil || *dbStudentID != studentID {
		return apierror.Forbidden("FORBIDDEN", "You can only manage your own scheduled messages in this conversation")
	}
	if deliveryStatus == MessageDeliveryStatusSent {
		return apierror.Conflict("MESSAGE_ALREADY_SENT", "Scheduled message has already been delivered")
	}
	if deliveryStatus == MessageDeliveryStatusCancelled {
		return apierror.Conflict("MESSAGE_ALREADY_CANCELLED", "Scheduled message has already been cancelled")
	}
	return apierror.Conflict("INVALID_DELIVERY_STATUS", "Message is not in scheduled state")
}

// ScheduledMessageDispatchRecord contains the claimed scheduled message details needed for notification dispatch.
type ScheduledMessageDispatchRecord struct {
	ID             string
	SchoolID       string
	ClassID        *string
	StudentUserID  *string
	SenderID       string
	SenderName     string
	SenderNameEn   string
	SenderRole     string
	RecipientID    string
	Body           string
	AttachmentKey  *string
	AttachmentName *string
	AttachmentMime *string
}

// ClaimDueScheduledMessages atomically claims due scheduled home-school messages using
// FOR UPDATE SKIP LOCKED and transitions them from 'scheduled' to 'sent' so concurrent
// workers or restarts never deliver the same message twice.
func (r *CommunicationRepository) ClaimDueScheduledMessages(ctx context.Context, now time.Time) ([]ScheduledMessageDispatchRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	nowUTC := now.UTC()
	claimed := make([]ScheduledMessageDispatchRecord, 0)
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		rows, err := tx.Query(
			ctx,
			`SELECT m.id, m.school_id, m.class_id, m.student_user_id,
			        m.sender_user_id, su.display_name, su.display_name_en, su.role,
			        m.recipient_user_id, m.body, m.attachment_key, m.attachment_name, m.attachment_mime
			 FROM home_school_messages m
			 JOIN users su ON su.id = m.sender_user_id
			 WHERE m.delivery_status = 'scheduled'
			   AND m.scheduled_at IS NOT NULL
			   AND m.scheduled_at <= $1
			 ORDER BY m.scheduled_at ASC, m.id ASC
			 LIMIT 50
			 FOR UPDATE OF m SKIP LOCKED`,
			nowUTC,
		)
		if err != nil {
			return err
		}
		ids := make([]string, 0)
		for rows.Next() {
			var rec ScheduledMessageDispatchRecord
			if scanErr := rows.Scan(
				&rec.ID, &rec.SchoolID, &rec.ClassID, &rec.StudentUserID,
				&rec.SenderID, &rec.SenderName, &rec.SenderNameEn, &rec.SenderRole,
				&rec.RecipientID, &rec.Body, &rec.AttachmentKey, &rec.AttachmentName, &rec.AttachmentMime,
			); scanErr != nil {
				rows.Close()
				return scanErr
			}
			claimed = append(claimed, rec)
			ids = append(ids, rec.ID)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()

		if len(ids) == 0 {
			return nil
		}
		_, err = tx.Exec(
			ctx,
			`UPDATE home_school_messages
			 SET delivery_status = 'sent',
			     delivered_at = $1,
			     created_at = $1
			 WHERE id = ANY($2)
			   AND delivery_status = 'scheduled'`,
			nowUTC, ids,
		)
		return err
	})
	if err != nil {
		return nil, err
	}
	return claimed, nil
}

func (r *CommunicationRepository) RecallMessage(ctx context.Context, userID, messageID string) (string, string, error) {
	if err := RequirePool(r.pool); err != nil {
		return "", "", err
	}
	var (
		senderID       string
		createdAt      time.Time
		recalledAt     *time.Time
		deliveryStatus string
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT sender_user_id, created_at, recalled_at, delivery_status FROM home_school_messages WHERE id = $1 LIMIT 1`,
		messageID,
	).Scan(&senderID, &createdAt, &recalledAt, &deliveryStatus)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", apierror.NotFound("NOT_FOUND", "Message not found")
		}
		return "", "", apierror.Internal("Failed to fetch message")
	}
	if senderID != userID {
		return "", "", apierror.Forbidden("FORBIDDEN", "Only the sender can recall this message")
	}
	if deliveryStatus != MessageDeliveryStatusSent {
		return "", "", apierror.Conflict("MESSAGE_NOT_SENT", "Only delivered messages can be recalled")
	}
	if recalledAt != nil {
		return messageID, FormatISO(*recalledAt), nil
	}
	if time.Since(createdAt) > 2*time.Minute {
		return "", "", apierror.Conflict("RECALL_WINDOW_EXPIRED", "Messages can only be recalled within 2 minutes of sending")
	}
	now := time.Now().UTC()
	if _, err := r.pool.Exec(
		ctx,
		`UPDATE home_school_messages SET recalled_at = $1, recalled_by = $2 WHERE id = $3`,
		now, userID, messageID,
	); err != nil {
		return "", "", apierror.Internal("Failed to recall message")
	}
	return messageID, FormatISO(now), nil
}

// ==================== Parent Weekly Reports ====================

type ParentWeeklyReportItem struct {
	ID              string         `json:"id"`
	StudentUserID   string         `json:"studentUserId"`
	ParentUserID    string         `json:"parentUserId"`
	Locale          string         `json:"locale"`
	WeekStart       string         `json:"weekStart"`
	WeekEnd         string         `json:"weekEnd"`
	Title           string         `json:"title"`
	Summary         string         `json:"summary"`
	Highlights      []string       `json:"highlights"`
	WeakPoints      []string       `json:"weakPoints"`
	StudyHabits     []string       `json:"studyHabits"`
	ParentTips      []string       `json:"parentTips"`
	ChecklistState  []string       `json:"checklistState"`
	MetricsSnapshot map[string]any `json:"metricsSnapshot"`
	AIProvider      *string        `json:"aiProvider"`
	AIModel         *string        `json:"aiModel"`
	UsedFallback    bool           `json:"usedFallback"`
	CreatedAt       string         `json:"createdAt"`
}

func scanWeeklyReport(row pgx.Row) (*ParentWeeklyReportItem, error) {
	var (
		rep                                               ParentWeeklyReportItem
		hiJSON, wpJSON, shJSON, ptJSON, csJSON, msJSON    string
		usedFallback                                      int
		createdAt                                         time.Time
	)
	if err := row.Scan(
		&rep.ID, &rep.StudentUserID, &rep.ParentUserID, &rep.Locale, &rep.WeekStart, &rep.WeekEnd,
		&rep.Title, &rep.Summary, &hiJSON, &wpJSON, &shJSON, &ptJSON, &csJSON, &msJSON,
		&rep.AIProvider, &rep.AIModel, &usedFallback, &createdAt,
	); err != nil {
		return nil, err
	}
	rep.Highlights = make([]string, 0)
	_ = json.Unmarshal([]byte(hiJSON), &rep.Highlights)
	rep.WeakPoints = make([]string, 0)
	_ = json.Unmarshal([]byte(wpJSON), &rep.WeakPoints)
	rep.StudyHabits = make([]string, 0)
	_ = json.Unmarshal([]byte(shJSON), &rep.StudyHabits)
	rep.ParentTips = make([]string, 0)
	_ = json.Unmarshal([]byte(ptJSON), &rep.ParentTips)
	rep.ChecklistState = make([]string, 0)
	_ = json.Unmarshal([]byte(csJSON), &rep.ChecklistState)
	if rep.ChecklistState == nil {
		rep.ChecklistState = make([]string, 0)
	}
	rep.MetricsSnapshot = map[string]any{}
	_ = json.Unmarshal([]byte(msJSON), &rep.MetricsSnapshot)
	rep.UsedFallback = usedFallback == 1
	rep.CreatedAt = FormatISO(createdAt)
	return &rep, nil
}

func (r *CommunicationRepository) ListWeeklyReports(ctx context.Context, parentID, studentID string) ([]ParentWeeklyReportItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, student_user_id, parent_user_id, locale, week_start, week_end,
		        title, summary, highlights_json, weak_points_json, study_habits_json,
		        parent_tips_json, COALESCE(checklist_state_json, '[]'), metrics_snapshot_json,
		        ai_provider, ai_model, used_fallback, created_at
		 FROM parent_weekly_reports
		 WHERE student_user_id = $1 AND parent_user_id = $2
		 ORDER BY created_at DESC
		 LIMIT 20`,
		studentID, parentID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to list weekly reports")
	}
	defer rows.Close()

	list := make([]ParentWeeklyReportItem, 0)
	for rows.Next() {
		rep, err := scanWeeklyReport(rows)
		if err == nil {
			list = append(list, *rep)
		}
	}
	return list, nil
}

func (r *CommunicationRepository) GetWeeklyReport(ctx context.Context, parentID, studentID, reportID string) (*ParentWeeklyReportItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rep, err := scanWeeklyReport(r.pool.QueryRow(
		ctx,
		`SELECT id, student_user_id, parent_user_id, locale, week_start, week_end,
		        title, summary, highlights_json, weak_points_json, study_habits_json,
		        parent_tips_json, COALESCE(checklist_state_json, '[]'), metrics_snapshot_json,
		        ai_provider, ai_model, used_fallback, created_at
		 FROM parent_weekly_reports
		 WHERE id = $1 AND student_user_id = $2 AND parent_user_id = $3
		 LIMIT 1`,
		reportID, studentID, parentID,
	))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Weekly report not found")
		}
		return nil, apierror.Internal("Failed to load weekly report")
	}
	return rep, nil
}

// LoadParentWeeklyReportByID loads a weekly report by ID for background scheduler reuse.
func LoadParentWeeklyReportByID(ctx context.Context, pool *pgxpool.Pool, reportID string) (*ParentWeeklyReportItem, error) {
	if err := RequirePool(pool); err != nil {
		return nil, err
	}
	rep, err := scanWeeklyReport(pool.QueryRow(
		ctx,
		`SELECT id, student_user_id, parent_user_id, locale, week_start, week_end,
		        title, summary, highlights_json, weak_points_json, study_habits_json,
		        parent_tips_json, COALESCE(checklist_state_json, '[]'), metrics_snapshot_json,
		        ai_provider, ai_model, used_fallback, created_at
		 FROM parent_weekly_reports
		 WHERE id = $1
		 LIMIT 1`,
		strings.TrimSpace(reportID),
	))
	if err != nil {
		return nil, err
	}
	return rep, nil
}

func snapshotIntValue(snapshot map[string]any, key string) int {
	if snapshot == nil {
		return 0
	}
	raw, ok := snapshot[key]
	if !ok || raw == nil {
		return 0
	}
	switch v := raw.(type) {
	case int:
		return v
	case int64:
		return int(v)
	case float64:
		return int(v)
	case json.Number:
		if n, err := v.Int64(); err == nil {
			return int(n)
		}
		if f, err := v.Float64(); err == nil {
			return int(f)
		}
	}
	return 0
}

// NeedsSubjectBreakdownBackfill reports whether a historical weekly report snapshot
// is missing subjectBreakdown while having at least one assignment in the period.
func NeedsSubjectBreakdownBackfill(snapshot map[string]any) bool {
	if snapshot == nil || snapshotIntValue(snapshot, "totalAssignments") <= 0 {
		return false
	}
	raw, exists := snapshot["subjectBreakdown"]
	if !exists || raw == nil {
		return true
	}
	switch v := raw.(type) {
	case []any:
		return len(v) == 0
	case []ai.ParentWeeklySubjectMetric:
		return len(v) == 0
	default:
		return false
	}
}

func normalizeWeeklyDateOnly(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) >= 10 {
		return trimmed[:10]
	}
	return trimmed
}

// BackfillWeeklyReportsSubjectBreakdown fills missing subjectBreakdown entries on demand
// for historical reports that have totalAssignments > 0, without issuing extra queries
// for reports that already contain subject breakdown data or have zero assignments.
func (r *CommunicationRepository) BackfillWeeklyReportsSubjectBreakdown(ctx context.Context, reports []ParentWeeklyReportItem) {
	if r == nil || r.pool == nil || len(reports) == 0 {
		return
	}
	aiRepo := NewAIRepository(r.pool)
	classIDsByStudent := make(map[string][]string)

	for i := range reports {
		rep := &reports[i]
		if !NeedsSubjectBreakdownBackfill(rep.MetricsSnapshot) {
			continue
		}
		startDate := normalizeWeeklyDateOnly(rep.WeekStart)
		endDate := normalizeWeeklyDateOnly(rep.WeekEnd)
		if startDate == "" || endDate == "" || strings.TrimSpace(rep.StudentUserID) == "" {
			continue
		}
		classIDs, cached := classIDsByStudent[rep.StudentUserID]
		if !cached {
			ids, _, err := aiRepo.GetStudentEnrolledClasses(ctx, rep.StudentUserID)
			if err != nil {
				classIDsByStudent[rep.StudentUserID] = nil
				continue
			}
			classIDs = ids
			classIDsByStudent[rep.StudentUserID] = classIDs
		}
		if len(classIDs) == 0 {
			continue
		}
		agg, err := aiRepo.AggregateWeeklyPeriodData(ctx, rep.StudentUserID, classIDs, startDate, endDate, rep.Locale)
		if err != nil || len(agg.SubjectBreakdown) == 0 {
			continue
		}
		if rep.MetricsSnapshot == nil {
			rep.MetricsSnapshot = map[string]any{}
		}
		rep.MetricsSnapshot["subjectBreakdown"] = agg.SubjectBreakdown
	}
}

// BackfillWeeklyReportSubjectBreakdown fills missing subjectBreakdown for a single historical report.
func (r *CommunicationRepository) BackfillWeeklyReportSubjectBreakdown(ctx context.Context, rep *ParentWeeklyReportItem) {
	if r == nil || r.pool == nil || rep == nil || !NeedsSubjectBreakdownBackfill(rep.MetricsSnapshot) {
		return
	}
	startDate := normalizeWeeklyDateOnly(rep.WeekStart)
	endDate := normalizeWeeklyDateOnly(rep.WeekEnd)
	if startDate == "" || endDate == "" || strings.TrimSpace(rep.StudentUserID) == "" {
		return
	}
	aiRepo := NewAIRepository(r.pool)
	classIDs, _, err := aiRepo.GetStudentEnrolledClasses(ctx, rep.StudentUserID)
	if err != nil || len(classIDs) == 0 {
		return
	}
	agg, err := aiRepo.AggregateWeeklyPeriodData(ctx, rep.StudentUserID, classIDs, startDate, endDate, rep.Locale)
	if err != nil || len(agg.SubjectBreakdown) == 0 {
		return
	}
	if rep.MetricsSnapshot == nil {
		rep.MetricsSnapshot = map[string]any{}
	}
	rep.MetricsSnapshot["subjectBreakdown"] = agg.SubjectBreakdown
}

func (r *CommunicationRepository) UpdateWeeklyReportChecklist(
	ctx context.Context,
	schoolID, parentID, studentID, reportID string,
	actionIDs []string,
) ([]string, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if actionIDs == nil {
		actionIDs = make([]string, 0)
	}
	encoded, err := json.Marshal(actionIDs)
	if err != nil {
		return nil, apierror.Internal("Failed to encode checklist state")
	}

	var updatedID string
	err = r.pool.QueryRow(
		ctx,
		`UPDATE parent_weekly_reports
		 SET checklist_state_json = $1
		 WHERE id = $2
		   AND student_user_id = $3
		   AND parent_user_id = $4
		   AND school_id = $5
		 RETURNING id`,
		string(encoded), reportID, studentID, parentID, schoolID,
	).Scan(&updatedID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Weekly report not found")
		}
		return nil, apierror.Internal("Failed to update weekly report checklist")
	}
	return actionIDs, nil
}

func (r *CommunicationRepository) UpdateWeeklyReportContent(
	ctx context.Context,
	schoolID, parentID, studentID, reportID string,
	title, summary string,
	highlights, weakPoints, parentTips []string,
) (*ParentWeeklyReportItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if highlights == nil {
		highlights = make([]string, 0)
	}
	if weakPoints == nil {
		weakPoints = make([]string, 0)
	}
	if parentTips == nil {
		parentTips = make([]string, 0)
	}
	hiJSON, err := json.Marshal(highlights)
	if err != nil {
		return nil, apierror.Internal("Failed to encode weekly report highlights")
	}
	wpJSON, err := json.Marshal(weakPoints)
	if err != nil {
		return nil, apierror.Internal("Failed to encode weekly report weak points")
	}
	ptJSON, err := json.Marshal(parentTips)
	if err != nil {
		return nil, apierror.Internal("Failed to encode weekly report parent tips")
	}

	rep, err := scanWeeklyReport(r.pool.QueryRow(
		ctx,
		`UPDATE parent_weekly_reports
		 SET title = $1,
		     summary = $2,
		     highlights_json = $3,
		     weak_points_json = $4,
		     parent_tips_json = $5
		 WHERE id = $6
		   AND student_user_id = $7
		   AND parent_user_id = $8
		   AND school_id = $9
		 RETURNING id, student_user_id, parent_user_id, locale, week_start, week_end,
		           title, summary, highlights_json, weak_points_json, study_habits_json,
		           parent_tips_json, COALESCE(checklist_state_json, '[]'), metrics_snapshot_json,
		           ai_provider, ai_model, used_fallback, created_at`,
		title, summary, string(hiJSON), string(wpJSON), string(ptJSON),
		reportID, studentID, parentID, schoolID,
	))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Weekly report not found")
		}
		return nil, apierror.Internal("Failed to update weekly report")
	}
	return rep, nil
}

// ==================== Teacher Batch Messaging ====================

type MessageBatchRecord struct {
	ID              string
	SchoolID        string
	TeacherID       string
	IdempotencyKey  string
	SubjectTemplate string
	BodyTemplate    string
	Locale          string
	AttachmentKey   *string
	AttachmentName  *string
	AttachmentMime  *string
	AttachmentSize  *int64
	TotalCount      int
	SentCount       int
	FailedCount     int
	Status          string
	CreatedAt       string
	CompletedAt     *string
}

type MessageBatchItemRecord struct {
	ID            string
	BatchID       string
	Seq           int
	StudentUserID string
	ParentUserID  string
	ClassID       *string
	Status        string
	MessageID     *string
	ErrorCode     string
	ErrorMessage  string
	CreatedAt     string
}

type BatchUserMeta struct {
	ID            string
	SchoolID      string
	Role          string
	Status        string
	DisplayName   string
	DisplayNameEn string
}

type BatchClassMeta struct {
	ID          string
	ClassName   string
	ClassNameEn string
}

type TeacherBatchRecipientContext struct {
	LinkedPairs    map[string]bool             // key: studentID + "::" + parentID
	StudentClasses map[string][]BatchClassMeta // key: studentID -> classes taught by teacher (or school classes for admin)
	Users          map[string]BatchUserMeta    // key: userID
}

// ReserveMessageBatch atomically inserts a new batch row with status='processing'.
// Returns (record, true, nil) if newly reserved, or (existing, false, nil) if (teacher_id, idempotency_key) already exists.
func (r *CommunicationRepository) ReserveMessageBatch(
	ctx context.Context,
	teacher *auth.AuthUser,
	idempotencyKey string,
	subjectTemplate, bodyTemplate, locale string,
	attachKey, attachName, attachMime *string,
	attachSize *int64,
	totalCount int,
) (MessageBatchRecord, bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return MessageBatchRecord{}, false, err
	}
	id := auth.NewID("mbat", 12)
	now := time.Now().UTC()

	var insertedID string
	err := r.pool.QueryRow(
		ctx,
		`INSERT INTO teacher_message_batches (
		   id, school_id, teacher_id, idempotency_key,
		   subject_template, body_template, locale,
		   attachment_key, attachment_name, attachment_mime, attachment_size,
		   total_count, sent_count, failed_count, status, created_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 0, 0, 'processing', $13)
		 ON CONFLICT (teacher_id, idempotency_key) DO NOTHING
		 RETURNING id`,
		id, teacher.SchoolID, teacher.ID, idempotencyKey,
		subjectTemplate, bodyTemplate, locale,
		attachKey, attachName, attachMime, attachSize,
		totalCount, now,
	).Scan(&insertedID)
	if err == nil {
		return MessageBatchRecord{
			ID:              insertedID,
			SchoolID:        teacher.SchoolID,
			TeacherID:       teacher.ID,
			IdempotencyKey:  idempotencyKey,
			SubjectTemplate: subjectTemplate,
			BodyTemplate:    bodyTemplate,
			Locale:          locale,
			AttachmentKey:   attachKey,
			AttachmentName:  attachName,
			AttachmentMime:  attachMime,
			AttachmentSize:  attachSize,
			TotalCount:      totalCount,
			Status:          "processing",
			CreatedAt:       FormatISO(now),
		}, true, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return MessageBatchRecord{}, false, apierror.Internal("Failed to reserve message batch")
	}

	existing, err := r.GetMessageBatchByIdempotencyKey(ctx, teacher.ID, idempotencyKey)
	if err != nil {
		return MessageBatchRecord{}, false, err
	}
	return existing, false, nil
}

func (r *CommunicationRepository) GetMessageBatchByIdempotencyKey(
	ctx context.Context,
	teacherID, idempotencyKey string,
) (MessageBatchRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return MessageBatchRecord{}, err
	}
	var (
		rec         MessageBatchRecord
		createdAt   time.Time
		completedAt *time.Time
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, teacher_id, idempotency_key,
		        subject_template, body_template, locale,
		        attachment_key, attachment_name, attachment_mime, attachment_size,
		        total_count, sent_count, failed_count, status, created_at, completed_at
		 FROM teacher_message_batches
		 WHERE teacher_id = $1 AND idempotency_key = $2
		 LIMIT 1`,
		teacherID, idempotencyKey,
	).Scan(
		&rec.ID, &rec.SchoolID, &rec.TeacherID, &rec.IdempotencyKey,
		&rec.SubjectTemplate, &rec.BodyTemplate, &rec.Locale,
		&rec.AttachmentKey, &rec.AttachmentName, &rec.AttachmentMime, &rec.AttachmentSize,
		&rec.TotalCount, &rec.SentCount, &rec.FailedCount, &rec.Status, &createdAt, &completedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return MessageBatchRecord{}, apierror.NotFound("NOT_FOUND", "Message batch not found")
		}
		return MessageBatchRecord{}, apierror.Internal("Failed to load message batch")
	}
	rec.CreatedAt = FormatISO(createdAt)
	rec.CompletedAt = FormatISOPtr(completedAt)
	return rec, nil
}

func (r *CommunicationRepository) ListMessageBatchItems(ctx context.Context, batchID string) ([]MessageBatchItemRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, batch_id, seq, student_user_id, parent_user_id, class_id,
		        status, message_id, COALESCE(error_code, ''), COALESCE(error_message, ''), created_at
		 FROM teacher_message_batch_items
		 WHERE batch_id = $1
		 ORDER BY seq ASC`,
		batchID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to load message batch items")
	}
	defer rows.Close()

	items := make([]MessageBatchItemRecord, 0)
	for rows.Next() {
		var (
			it        MessageBatchItemRecord
			createdAt time.Time
		)
		if err := rows.Scan(
			&it.ID, &it.BatchID, &it.Seq, &it.StudentUserID, &it.ParentUserID, &it.ClassID,
			&it.Status, &it.MessageID, &it.ErrorCode, &it.ErrorMessage, &createdAt,
		); err != nil {
			return nil, apierror.Internal("Failed to scan message batch item")
		}
		it.CreatedAt = FormatISO(createdAt)
		items = append(items, it)
	}
	return items, nil
}

// BatchMessageInsert describes a single home-school message row to be persisted via BulkInsertBatchMessages.
type BatchMessageInsert struct {
	ID              string
	ClassID         *string
	StudentUserID   *string
	RecipientUserID string
	Subject         string
	Body            string
}

type batchMessageColumns struct {
	ids          []string
	classIDs     []*string
	recipientIDs []string
	studentIDs   []*string
	subjects     []string
	bodies       []string
}

func buildBatchMessageColumns(items []BatchMessageInsert) batchMessageColumns {
	n := len(items)
	cols := batchMessageColumns{
		ids:          make([]string, n),
		classIDs:     make([]*string, n),
		recipientIDs: make([]string, n),
		studentIDs:   make([]*string, n),
		subjects:     make([]string, n),
		bodies:       make([]string, n),
	}
	for i, m := range items {
		id := m.ID
		if id == "" {
			id = auth.NewID("msg", 12)
		}
		cols.ids[i] = id
		cols.classIDs[i] = m.ClassID
		cols.recipientIDs[i] = m.RecipientUserID
		cols.studentIDs[i] = m.StudentUserID
		cols.subjects[i] = m.Subject
		cols.bodies[i] = m.Body
	}
	return cols
}

// BulkInsertBatchMessages persists a batch of home-school messages in chunked UNNEST statements
// without re-querying the users table per recipient. Returns the persisted message IDs in input order.
func (r *CommunicationRepository) BulkInsertBatchMessages(
	ctx context.Context,
	sender *auth.AuthUser,
	items []BatchMessageInsert,
	attachKey, attachName, attachMime *string,
	attachSize *int64,
) ([]string, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if sender == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	if len(items) == 0 {
		return make([]string, 0), nil
	}

	now := time.Now().UTC()
	insertedIDs := make([]string, 0, len(items))
	for start := 0; start < len(items); start += communicationBulkBatchSize {
		end := min(start+communicationBulkBatchSize, len(items))
		cols := buildBatchMessageColumns(items[start:end])
		if _, err := r.pool.Exec(
			ctx,
			`INSERT INTO home_school_messages (
			   id, school_id, class_id, sender_user_id, recipient_user_id,
			   student_user_id, subject, body, read_at, created_at,
			   attachment_key, attachment_name, attachment_mime, attachment_size
			 )
			 SELECT
			   t.id, $1::text, t.class_id, $2::text, t.recipient_user_id,
			   t.student_user_id, t.subject, t.body, NULL, $3::timestamptz,
			   $4::text, $5::text, $6::text, $7::integer
			 FROM UNNEST(
			   $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[]
			 ) AS t(id, class_id, recipient_user_id, student_user_id, subject, body)`,
			sender.SchoolID, sender.ID, now,
			attachKey, attachName, attachMime, attachSize,
			cols.ids, cols.classIDs, cols.recipientIDs, cols.studentIDs, cols.subjects, cols.bodies,
		); err != nil {
			return nil, apierror.Internal("Failed to send batch messages")
		}
		insertedIDs = append(insertedIDs, cols.ids...)
	}
	return insertedIDs, nil
}

type batchItemColumns struct {
	ids           []string
	seqs          []int
	studentIDs    []string
	parentIDs     []string
	classIDs      []*string
	statuses      []string
	messageIDs    []*string
	errorCodes    []*string
	errorMessages []*string
}

func buildBatchItemColumns(items []MessageBatchItemRecord) batchItemColumns {
	n := len(items)
	cols := batchItemColumns{
		ids:           make([]string, n),
		seqs:          make([]int, n),
		studentIDs:    make([]string, n),
		parentIDs:     make([]string, n),
		classIDs:      make([]*string, n),
		statuses:      make([]string, n),
		messageIDs:    make([]*string, n),
		errorCodes:    make([]*string, n),
		errorMessages: make([]*string, n),
	}
	for i, it := range items {
		itemID := it.ID
		if itemID == "" {
			itemID = auth.NewID("mbi", 12)
		}
		var errCodePtr, errMsgPtr *string
		if v := strings.TrimSpace(it.ErrorCode); v != "" {
			errCodePtr = &v
		}
		if v := strings.TrimSpace(it.ErrorMessage); v != "" {
			errMsgPtr = &v
		}
		cols.ids[i] = itemID
		cols.seqs[i] = it.Seq
		cols.studentIDs[i] = it.StudentUserID
		cols.parentIDs[i] = it.ParentUserID
		cols.classIDs[i] = it.ClassID
		cols.statuses[i] = it.Status
		cols.messageIDs[i] = it.MessageID
		cols.errorCodes[i] = errCodePtr
		cols.errorMessages[i] = errMsgPtr
	}
	return cols
}

func (r *CommunicationRepository) FinalizeMessageBatch(
	ctx context.Context,
	batchID string,
	status string,
	sentCount, failedCount int,
	items []MessageBatchItemRecord,
) (string, error) {
	if err := RequirePool(r.pool); err != nil {
		return "", err
	}
	var now time.Time
	if err := WithTxInternal(ctx, r.pool, "Failed to begin batch finalization transaction", "Failed to commit message batch finalization", func(tx pgx.Tx) error {
		now = time.Now().UTC()
		for start := 0; start < len(items); start += communicationBulkBatchSize {
			end := min(start+communicationBulkBatchSize, len(items))
			cols := buildBatchItemColumns(items[start:end])
			if _, err := tx.Exec(
				ctx,
				`INSERT INTO teacher_message_batch_items (
				   id, batch_id, seq, student_user_id, parent_user_id, class_id,
				   status, message_id, error_code, error_message, created_at
				 )
				 SELECT
				   t.id, $1::text, t.seq, t.student_user_id, t.parent_user_id, t.class_id,
				   t.status, t.message_id, t.error_code, t.error_message, $2::timestamptz
				 FROM UNNEST(
				   $3::text[], $4::integer[], $5::text[], $6::text[], $7::text[],
				   $8::text[], $9::text[], $10::text[], $11::text[]
				 ) AS t(
				   id, seq, student_user_id, parent_user_id, class_id,
				   status, message_id, error_code, error_message
				 )
				 ON CONFLICT (batch_id, seq) DO NOTHING`,
				batchID, now,
				cols.ids, cols.seqs, cols.studentIDs, cols.parentIDs, cols.classIDs,
				cols.statuses, cols.messageIDs, cols.errorCodes, cols.errorMessages,
			); err != nil {
				return apierror.Internal("Failed to persist batch delivery item")
			}
		}

		if _, err := tx.Exec(
			ctx,
			`UPDATE teacher_message_batches
			 SET status = $1, sent_count = $2, failed_count = $3, completed_at = $4
			 WHERE id = $5`,
			status, sentCount, failedCount, now, batchID,
		); err != nil {
			return apierror.Internal("Failed to update message batch status")
		}
		return nil
	}); err != nil {
		return "", err
	}
	return FormatISO(now), nil
}

// LoadTeacherBatchRecipientContext bulk-loads parent-student bindings, teaching eligibility & class metadata,
// and user display names for all target student/parent IDs in a single batch without per-recipient N+1 queries.
func (r *CommunicationRepository) LoadTeacherBatchRecipientContext(
	ctx context.Context,
	teacher *auth.AuthUser,
	studentIDs, parentIDs []string,
) (TeacherBatchRecipientContext, error) {
	if err := RequirePool(r.pool); err != nil {
		return TeacherBatchRecipientContext{}, err
	}
	res := TeacherBatchRecipientContext{
		LinkedPairs:    make(map[string]bool),
		StudentClasses: make(map[string][]BatchClassMeta),
		Users:          make(map[string]BatchUserMeta),
	}

	// 1. Bulk-load parent-student links
	if len(studentIDs) > 0 && len(parentIDs) > 0 {
		lRows, err := r.pool.Query(
			ctx,
			`SELECT student_user_id, parent_user_id
			 FROM parent_student_links
			 WHERE student_user_id = ANY($1) AND parent_user_id = ANY($2)`,
			studentIDs, parentIDs,
		)
		if err != nil {
			return TeacherBatchRecipientContext{}, apierror.Internal("Failed to verify parent-student links")
		}
		for lRows.Next() {
			var sid, pid string
			if lRows.Scan(&sid, &pid) == nil {
				res.LinkedPairs[sid+"::"+pid] = true
			}
		}
		lRows.Close()
	}

	// 2. Bulk-load teaching eligibility and enrolled class names
	if len(studentIDs) > 0 {
		var (
			cRows pgx.Rows
			err   error
		)
		if teacher.Role == "admin" {
			cRows, err = r.pool.Query(
				ctx,
				`SELECT ce.student_user_id, gc.id, gc.class_name, gc.class_name_en
				 FROM class_enrollments ce
				 JOIN grades_classes gc ON gc.id = ce.class_id
				 WHERE ce.student_user_id = ANY($1)
				   AND gc.school_id = $2
				 ORDER BY ce.enrolled_at ASC, gc.id ASC`,
				studentIDs, teacher.SchoolID,
			)
		} else {
			cRows, err = r.pool.Query(
				ctx,
				`SELECT DISTINCT ce.student_user_id, gc.id, gc.class_name, gc.class_name_en
				 FROM class_enrollments ce
				 JOIN grades_classes gc ON gc.id = ce.class_id
				 WHERE ce.student_user_id = ANY($1)
				   AND `+TeacherClassAccessPredicate("gc", "$2", "$3", false)+`
				 ORDER BY ce.student_user_id ASC, gc.id ASC`,
				studentIDs, teacher.ID, teacher.SchoolID,
			)
		}
		if err != nil {
			return TeacherBatchRecipientContext{}, apierror.Internal("Failed to verify teaching relationships")
		}
		for cRows.Next() {
			var (
				sid string
				cm  BatchClassMeta
			)
			if cRows.Scan(&sid, &cm.ID, &cm.ClassName, &cm.ClassNameEn) == nil {
				res.StudentClasses[sid] = append(res.StudentClasses[sid], cm)
			}
		}
		cRows.Close()
	}

	// 3. Bulk-load user metadata (students + parents)
	userIDSet := make(map[string]struct{}, len(studentIDs)+len(parentIDs))
	allUserIDs := make([]string, 0, len(studentIDs)+len(parentIDs))
	for _, id := range studentIDs {
		if _, ok := userIDSet[id]; !ok {
			userIDSet[id] = struct{}{}
			allUserIDs = append(allUserIDs, id)
		}
	}
	for _, id := range parentIDs {
		if _, ok := userIDSet[id]; !ok {
			userIDSet[id] = struct{}{}
			allUserIDs = append(allUserIDs, id)
		}
	}
	if len(allUserIDs) > 0 {
		uRows, err := r.pool.Query(
			ctx,
			`SELECT id, school_id, role, status, display_name, display_name_en
			 FROM users
			 WHERE id = ANY($1)`,
			allUserIDs,
		)
		if err != nil {
			return TeacherBatchRecipientContext{}, apierror.Internal("Failed to load recipient profiles")
		}
		for uRows.Next() {
			var um BatchUserMeta
			if uRows.Scan(&um.ID, &um.SchoolID, &um.Role, &um.Status, &um.DisplayName, &um.DisplayNameEn) == nil {
				res.Users[um.ID] = um
			}
		}
		uRows.Close()
	}

	return res, nil
}
