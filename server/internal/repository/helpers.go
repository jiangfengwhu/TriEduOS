package repository

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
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

// formatRFC3339 formats a time.Time in UTC RFC3339 second precision.
func formatRFC3339(t time.Time) string {
	return t.UTC().Format(time.RFC3339)
}

// formatOptionalRFC3339 formats a nullable *time.Time into a nullable UTC RFC3339 string pointer.
func formatOptionalRFC3339(t *time.Time) *string {
	if t == nil {
		return nil
	}
	s := formatRFC3339(*t)
	return &s
}

// RequirePool ensures the PostgreSQL connection pool is configured.
func RequirePool(pool *pgxpool.Pool) error {
	if pool == nil {
		return apierror.New(503, "DB_UNAVAILABLE", "Database connection is not configured")
	}
	return nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

type txBeginner interface {
	Begin(ctx context.Context) (pgx.Tx, error)
}

// WithTx executes fn inside a PostgreSQL transaction via pgx.BeginFunc after verifying the pool.
// If fn returns an error or panics, the transaction is rolled back automatically.
func WithTx(ctx context.Context, pool *pgxpool.Pool, fn func(pgx.Tx) error) error {
	if err := RequirePool(pool); err != nil {
		return err
	}
	return withTx(ctx, pool, fn)
}

func withTx(ctx context.Context, db txBeginner, fn func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, db, fn)
}

// WithTxInternal executes fn inside a PostgreSQL transaction via pgx.BeginFunc, mapping
// Begin failures to apierror.Internal(beginMsg) and Commit failures to apierror.Internal(commitMsg),
// while returning RequirePool errors and callback errors unchanged.
func WithTxInternal(ctx context.Context, pool *pgxpool.Pool, beginMsg, commitMsg string, fn func(pgx.Tx) error) error {
	if err := RequirePool(pool); err != nil {
		return err
	}
	return withTxInternal(ctx, pool, beginMsg, commitMsg, fn)
}

func withTxInternal(ctx context.Context, db txBeginner, beginMsg, commitMsg string, fn func(pgx.Tx) error) error {
	var fnCalled bool
	var fnErr error
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		fnCalled = true
		fnErr = fn(tx)
		return fnErr
	})
	if err == nil {
		return nil
	}
	if !fnCalled {
		return apierror.Internal(beginMsg)
	}
	if fnErr != nil {
		return fnErr
	}
	return apierror.Internal(commitMsg)
}

// NotificationInput represents a persistent notification to dispatch non-blockingly.
type NotificationInput struct {
	SchoolID        string
	UserID          string
	Role            string
	Category        string
	Severity        string
	Title           string
	TitleEn         string
	Body            string
	BodyEn          string
	TargetView      string
	TargetEntityID  *string
	ChildStudentID  *string
	// NormalizedScore 为成绩类通知折合百分制后的得分（0-100），用于执行成绩预警阈值判定。
	NormalizedScore *float64
}

type userNotifPrefRow struct {
	enableGrade        int
	gradeThreshold     int
	enableAssignment   int
	enableAnnouncement int
	enableAttendance   int
	enableMessage      int
	enableAgent        int
	quietStart         *string
	quietEnd           *string
}

const (
	lowScoreAlertPrefixZh = "【低分预警】"
	lowScoreAlertPrefixEn = "[Low Score Alert] "
)

// ComputeNormalizedScorePercent 将原始得分与满分折算为百分制；当 maxScore <= 0 时返回 nil 以防止除零。
func ComputeNormalizedScorePercent(score float64, maxScore int) *float64 {
	if maxScore <= 0 {
		return nil
	}
	pct := (score / float64(maxScore)) * 100.0
	return &pct
}

// applyGradeThresholdAlert 根据用户的成绩预警阈值升级通知级别并在中英文标题中标注低分预警前缀。
// 家长角色坚持低焦虑伴学原则：禁用低分预警前缀与 warning 升级，保持温和 info 级别。
func applyGradeThresholdAlert(item NotificationInput, pref userNotifPrefRow) NotificationInput {
	if strings.EqualFold(strings.TrimSpace(item.Role), "parent") {
		return item
	}
	if item.Category != "grade" || pref.gradeThreshold <= 0 || item.NormalizedScore == nil {
		return item
	}
	if *item.NormalizedScore >= float64(pref.gradeThreshold) {
		return item
	}
	if item.Severity != "urgent" {
		item.Severity = "warning"
	}
	if item.Title != "" && !strings.HasPrefix(item.Title, lowScoreAlertPrefixZh) {
		item.Title = lowScoreAlertPrefixZh + item.Title
	}
	if item.TitleEn != "" && !strings.HasPrefix(item.TitleEn, lowScoreAlertPrefixEn) {
		item.TitleEn = lowScoreAlertPrefixEn + item.TitleEn
	}
	return item
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func notificationPreferencesToRow(pref NotificationPreferences) userNotifPrefRow {
	return userNotifPrefRow{
		enableGrade:        boolToInt(pref.EnableGradeAlerts),
		gradeThreshold:     pref.GradeThreshold,
		enableAssignment:   boolToInt(pref.EnableAssignmentAlerts),
		enableAnnouncement: boolToInt(pref.EnableAnnouncementAlerts),
		enableAttendance:   boolToInt(pref.EnableAttendanceAlerts),
		enableMessage:      boolToInt(pref.EnableMessageAlerts),
		enableAgent:        boolToInt(pref.EnableAgentAlerts),
		quietStart:         pref.QuietHoursStart,
		quietEnd:           pref.QuietHoursEnd,
	}
}

// resolveUserNotifPref 统一解析目标用户的通知偏好：优先使用数据库已保存配置，
// 缺失（未显式保存或批量查询降级）时回退至 DefaultNotificationPreferences，
// 确保与 GetNotificationPreferences 及前端设置面板保持单一事实来源。
func resolveUserNotifPref(prefsByUser map[string]userNotifPrefRow, userID string) userNotifPrefRow {
	if pref, ok := prefsByUser[userID]; ok {
		return pref
	}
	return notificationPreferencesToRow(DefaultNotificationPreferences(userID))
}

type dispatchedNotificationRow struct {
	item     NotificationInput
	isSilent int
}

// prepareDispatchedNotifications 按统一偏好解析结果执行分类开关过滤、低分预警升级与免打扰静默判定。
func prepareDispatchedNotifications(
	normalized []NotificationInput,
	prefsByUser map[string]userNotifPrefRow,
	now time.Time,
) []dispatchedNotificationRow {
	return prepareDispatchedNotificationsWithQuietHours(normalized, prefsByUser, now, true)
}

func prepareDispatchedNotificationsWithQuietHours(
	normalized []NotificationInput,
	prefsByUser map[string]userNotifPrefRow,
	now time.Time,
	applyQuietHours bool,
) []dispatchedNotificationRow {
	filtered := make([]dispatchedNotificationRow, 0, len(normalized))
	for _, item := range normalized {
		pref := resolveUserNotifPref(prefsByUser, item.UserID)
		if !isCategoryEnabled(pref, item.Category) {
			continue
		}
		// 成绩通知在分类开关放行后统一按用户（或默认）grade_threshold 执行低分预警升级
		item = applyGradeThresholdAlert(item, pref)
		isSilent := 0
		if applyQuietHours && item.Severity != "urgent" && pref.quietStart != nil && pref.quietEnd != nil {
			if IsWithinQuietHours(now, *pref.quietStart, *pref.quietEnd, DefaultSchoolTimezone) {
				isSilent = 1
			}
		}
		filtered = append(filtered, dispatchedNotificationRow{item: item, isSilent: isSilent})
	}
	return filtered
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

const notificationBatchSize = 500

type notificationDB interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
}

type notificationDispatchOptions struct {
	applyPreferences  bool
	applyQuietHours   bool
	skipIncomplete    bool
	trimDefaults      bool
	defaultCategory   string
	defaultSeverity   string
	forceSeverity     string
	defaultTargetView string
	batchSize         int
	strictError       bool
	now               time.Time
}

func poolNotificationDispatchOptions() notificationDispatchOptions {
	return notificationDispatchOptions{
		applyPreferences:  true,
		applyQuietHours:   true,
		skipIncomplete:    true,
		defaultSeverity:   "info",
		defaultTargetView: "overview",
		batchSize:         notificationBatchSize,
		strictError:       false,
	}
}

func txNotificationDispatchOptions() notificationDispatchOptions {
	opts := poolNotificationDispatchOptions()
	opts.strictError = true
	return opts
}

func urgentGuardrailNotificationDispatchOptions() notificationDispatchOptions {
	return notificationDispatchOptions{
		applyPreferences:  false,
		applyQuietHours:   false,
		skipIncomplete:    false,
		trimDefaults:      true,
		defaultCategory:   "agent",
		forceSeverity:     "urgent",
		defaultTargetView: "overview",
		batchSize:         notificationBatchSize,
		strictError:       true,
	}
}

func execNotificationUnnestBatch(ctx context.Context, db notificationDB, chunk []dispatchedNotificationRow) error {
	if db == nil || len(chunk) == 0 {
		return nil
	}
	n := len(chunk)

	ids := make([]string, n)
	schoolIDs := make([]string, n)
	userIDs := make([]string, n)
	roles := make([]string, n)
	categories := make([]string, n)
	severities := make([]string, n)
	titles := make([]string, n)
	titleEns := make([]string, n)
	bodies := make([]string, n)
	bodyEns := make([]string, n)
	targetViews := make([]string, n)
	targetEntityIDs := make([]*string, n)
	childStudentIDs := make([]*string, n)
	isSilents := make([]int, n)

	for i, row := range chunk {
		item := row.item
		ids[i] = auth.NewID("ntf", 12)
		schoolIDs[i] = item.SchoolID
		userIDs[i] = item.UserID
		roles[i] = item.Role
		categories[i] = item.Category
		severities[i] = item.Severity
		titles[i] = item.Title
		titleEns[i] = item.TitleEn
		bodies[i] = item.Body
		bodyEns[i] = item.BodyEn
		targetViews[i] = item.TargetView
		targetEntityIDs[i] = item.TargetEntityID
		childStudentIDs[i] = item.ChildStudentID
		isSilents[i] = row.isSilent
	}

	_, err := db.Exec(
		ctx,
		`INSERT INTO notifications (
			id, school_id, user_id, role, category, severity,
			title, title_en, body, body_en, target_view, target_entity_id, child_student_id,
			is_read, is_silent, created_at
		)
		SELECT id, school_id, user_id, role, category, severity,
		       title, title_en, body, body_en, target_view, target_entity_id, child_student_id,
		       0, is_silent, NOW()
		FROM UNNEST(
			$1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
			$7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[],
			$14::integer[]
		) AS t(
			id, school_id, user_id, role, category, severity,
			title, title_en, body, body_en, target_view, target_entity_id, child_student_id,
			is_silent
		)`,
		ids, schoolIDs, userIDs, roles, categories, severities,
		titles, titleEns, bodies, bodyEns, targetViews, targetEntityIDs, childStudentIDs,
		isSilents,
	)
	return err
}

func dispatchNotificationsWithDB(
	ctx context.Context,
	db notificationDB,
	items []NotificationInput,
	opts notificationDispatchOptions,
) error {
	if db == nil || len(items) == 0 {
		return nil
	}

	now := opts.now
	if now.IsZero() {
		now = time.Now().UTC()
	}

	normalized := make([]NotificationInput, 0, len(items))
	userIDSet := make(map[string]struct{}, len(items))
	for _, item := range items {
		if opts.skipIncomplete && (item.UserID == "" || item.Title == "") {
			continue
		}
		if opts.trimDefaults {
			item.Category = strings.TrimSpace(item.Category)
			item.TargetView = strings.TrimSpace(item.TargetView)
		}
		if item.Category == "" && opts.defaultCategory != "" {
			item.Category = opts.defaultCategory
		}
		if opts.forceSeverity != "" {
			item.Severity = opts.forceSeverity
		} else if item.Severity == "" && opts.defaultSeverity != "" {
			item.Severity = opts.defaultSeverity
		}
		if item.TargetView == "" && opts.defaultTargetView != "" {
			item.TargetView = opts.defaultTargetView
		}
		if opts.applyPreferences {
			userIDSet[item.UserID] = struct{}{}
		}
		normalized = append(normalized, item)
	}
	if len(normalized) == 0 {
		return nil
	}

	var filtered []dispatchedNotificationRow
	if opts.applyPreferences {
		// Fetch notification preferences for all target users in a single batch query.
		prefsByUser := make(map[string]userNotifPrefRow, len(userIDSet))
		uniqueUserIDs := make([]string, 0, len(userIDSet))
		for uid := range userIDSet {
			uniqueUserIDs = append(uniqueUserIDs, uid)
		}
		rows, err := db.Query(
			ctx,
			`SELECT user_id, enable_grade_alerts, grade_threshold, enable_assignment_alerts, enable_announcement_alerts,
			        enable_attendance_alerts, enable_message_alerts, enable_agent_alerts,
			        quiet_hours_start, quiet_hours_end
			 FROM notification_preferences
			 WHERE user_id = ANY($1)`,
			uniqueUserIDs,
		)
		if err != nil {
			if opts.strictError {
				return err
			}
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "notifications_preference_batch_lookup_failed",
				slog.String("error", err.Error()),
			)
		} else if rows != nil {
			for rows.Next() {
				var uid string
				var pref userNotifPrefRow
				if scanErr := rows.Scan(
					&uid,
					&pref.enableGrade, &pref.gradeThreshold, &pref.enableAssignment, &pref.enableAnnouncement,
					&pref.enableAttendance, &pref.enableMessage, &pref.enableAgent,
					&pref.quietStart, &pref.quietEnd,
				); scanErr != nil {
					if opts.strictError {
						rows.Close()
						return scanErr
					}
					continue
				}
				prefsByUser[uid] = pref
			}
			if rowsErr := rows.Err(); rowsErr != nil && opts.strictError {
				rows.Close()
				return rowsErr
			}
			rows.Close()
		}

		filtered = prepareDispatchedNotificationsWithQuietHours(normalized, prefsByUser, now, opts.applyQuietHours)
	} else {
		filtered = make([]dispatchedNotificationRow, len(normalized))
		for i, item := range normalized {
			filtered[i] = dispatchedNotificationRow{item: item, isSilent: 0}
		}
	}
	if len(filtered) == 0 {
		return nil
	}

	batchSize := opts.batchSize
	if batchSize <= 0 {
		batchSize = notificationBatchSize
	}
	for start := 0; start < len(filtered); start += batchSize {
		end := min(start+batchSize, len(filtered))
		chunk := filtered[start:end]
		if err := execNotificationUnnestBatch(ctx, db, chunk); err != nil {
			if opts.strictError {
				return err
			}
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "notifications_batch_dispatch_failed",
				slog.Int("count", len(chunk)),
				slog.String("error", err.Error()),
			)
		}
	}
	return nil
}

// DispatchNotifications inserts notifications non-blockingly in batches while honoring
// notification_preferences (per-category switches and quiet hours silence windows).
func DispatchNotifications(ctx context.Context, pool *pgxpool.Pool, items []NotificationInput) {
	if pool == nil || len(items) == 0 {
		return
	}
	_ = dispatchNotificationsWithDB(ctx, pool, items, poolNotificationDispatchOptions())
}
