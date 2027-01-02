package service

import (
	"context"
	"fmt"
	"log/slog"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/mail"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	defaultWeeklyReportScanInterval      = 1 * time.Hour
	defaultWeeklyReportRunBudget         = 90 * time.Second
	defaultWeeklyReportBatchLimit        = 50
	defaultWeeklyReportWorkerConcurrency = 6
	defaultWeeklyReportItemTimeout       = 18 * time.Second
	defaultWeeklyReportEmailTimeout      = 10 * time.Second
	defaultWeeklyReportFailureCooldown   = 2 * time.Hour
	defaultWeeklyReportTimezone          = "Asia/Shanghai"
	defaultWeeklyReportCronExpr          = "0 19 * * 5"
	defaultWeeklyReportGraceWait         = 30 * time.Minute
)

// WeeklyReportCandidate represents a linked (parent, student) pair eligible for weekly report generation.
type WeeklyReportCandidate struct {
	SchoolID                 string
	SchoolName               string
	SchoolNameEn             string
	ParentUserID             string
	ParentEmail              string
	ParentName               string
	ParentNameEn             string
	PreferredLocale          string
	IsDemo                   bool
	StudentUserID            string
	StudentName              string
	StudentNameEn            string
	CronExpr                 string
	Timezone                 string
	EnableWeeklyEmailSummary bool
	WeeklyEmailFrequency     string
	ExistingReportID         string
}

type weeklyReportCursor struct {
	WeekStart     string
	WeekEnd       string
	SchoolID      string
	ParentUserID  string
	StudentUserID string
}

func (c weeklyReportCursor) isSetForWeek(weekStart, weekEnd string) bool {
	return c.WeekStart == weekStart &&
		c.WeekEnd == weekEnd &&
		(c.SchoolID != "" || c.ParentUserID != "" || c.StudentUserID != "")
}

type weeklyReportStore interface {
	ListMissingWeeklyReportCandidates(ctx context.Context, weekStart, weekEnd string, limit int) ([]WeeklyReportCandidate, error)
	DispatchWeeklyReportReadyNotification(ctx context.Context, cand WeeklyReportCandidate, report repository.ParentWeeklyReportItem)
}

type cursorWeeklyReportStore interface {
	ListMissingWeeklyReportCandidatesAfter(ctx context.Context, weekStart, weekEnd string, cursor weeklyReportCursor, limit int) ([]WeeklyReportCandidate, error)
}

type weeklyReportEmailIdempotencyStore interface {
	ClaimWeeklyReportEmailDelivery(ctx context.Context, reportID string) (bool, error)
	ReleaseWeeklyReportEmailDelivery(ctx context.Context, reportID string) error
}

type weeklyReportExistingLoader interface {
	GetWeeklyReportByID(ctx context.Context, reportID string) (repository.ParentWeeklyReportItem, error)
}

type weeklyReportGenerator interface {
	GenerateParentWeeklyReport(ctx context.Context, parent *auth.AuthUser, studentID string, in GenerateWeeklyReportInput) (repository.ParentWeeklyReportItem, error)
}

// WeeklyReportQuotaChecker checks whether background AI generation is allowed for a given user/school.
// When it returns an error, the scheduler falls back to deterministic rule-based summary via ai.WithForceMock.
type WeeklyReportQuotaChecker func(ctx context.Context, user *auth.AuthUser, endpoint string) error

// WeeklyReportRunSummary summarizes a single scheduler sweep.
type WeeklyReportRunSummary struct {
	WeekStart       string
	WeekEnd         string
	Scanned         int
	Generated       int
	FallbackUsed    int
	SkippedOrFailed int
	EmailSent       int
	EmailFailed     int
}

type pgWeeklyReportStore struct {
	pool *pgxpool.Pool
}

func (s *pgWeeklyReportStore) ListMissingWeeklyReportCandidates(
	ctx context.Context,
	weekStart, weekEnd string,
	limit int,
) ([]WeeklyReportCandidate, error) {
	return s.ListMissingWeeklyReportCandidatesAfter(ctx, weekStart, weekEnd, weeklyReportCursor{}, limit)
}

func (s *pgWeeklyReportStore) ListMissingWeeklyReportCandidatesAfter(
	ctx context.Context,
	weekStart, weekEnd string,
	cursor weeklyReportCursor,
	limit int,
) ([]WeeklyReportCandidate, error) {
	if s == nil || s.pool == nil {
		return nil, nil
	}
	if limit <= 0 {
		limit = defaultWeeklyReportBatchLimit
	}

	demoUserIDs := weeklyReportDemoUserIDs()

	const baseSelect = `SELECT p.school_id, sch.name, COALESCE(sch.name_en, ''),
		        p.id, COALESCE(p.email, ''), p.display_name, COALESCE(p.display_name_en, ''),
		        COALESCE(p.preferred_locale, 'zh-CN'),
		        (COALESCE(sch.is_demo, FALSE) OR (p.id = ANY($4::text[]))),
		        psl.student_user_id, stu.display_name, COALESCE(stu.display_name_en, ''),
		        CASE WHEN COALESCE(aw.enabled, FALSE) = TRUE THEN COALESCE(aw.cron_expr, '') ELSE '' END,
		        CASE WHEN COALESCE(aw.enabled, FALSE) = TRUE THEN COALESCE(aw.timezone, '') ELSE '' END,
		        COALESCE(pcwes.enable_weekly_email_summary, np.enable_weekly_email_summary, 0),
		        COALESCE(pcwes.weekly_email_frequency, np.weekly_email_frequency, 'off'),
		        COALESCE(existing_rep.id, '')
		 FROM parent_student_links psl
		 JOIN users p ON p.id = psl.parent_user_id
		 JOIN users stu ON stu.id = psl.student_user_id
		 JOIN schools sch ON sch.id = p.school_id
		 LEFT JOIN notification_preferences np ON np.user_id = p.id
		 LEFT JOIN parent_child_weekly_email_subscriptions pcwes
		   ON pcwes.parent_user_id = p.id
		  AND pcwes.student_user_id = psl.student_user_id
		 LEFT JOIN LATERAL (
		   SELECT aw_inner.enabled, aw_inner.cron_expr, aw_inner.timezone
		   FROM agent_workflows aw_inner
		   WHERE aw_inner.school_id = p.school_id
		     AND aw_inner.user_id = p.id
		     AND aw_inner.student_id = psl.student_user_id
		     AND aw_inner.template_type = $3
		   ORDER BY aw_inner.updated_at DESC, aw_inner.id DESC
		   LIMIT 1
		 ) aw ON TRUE
		 LEFT JOIN LATERAL (
		   SELECT r_inner.id, r_inner.email_sent_at
		   FROM parent_weekly_reports r_inner
		   WHERE r_inner.student_user_id = psl.student_user_id
		     AND r_inner.parent_user_id = p.id
		     AND r_inner.week_start = $1
		     AND r_inner.week_end = $2
		   ORDER BY r_inner.created_at DESC, r_inner.id DESC
		   LIMIT 1
		 ) existing_rep ON TRUE
		 WHERE p.role = 'parent'
		   AND p.status = 'active'
		   AND stu.status = 'active'
		   AND p.school_id = stu.school_id
		   AND (
		     COALESCE(aw.enabled, FALSE) = TRUE
		     OR (
		       COALESCE(pcwes.enable_weekly_email_summary, np.enable_weekly_email_summary, 0) = 1
		       AND COALESCE(pcwes.weekly_email_frequency, np.weekly_email_frequency, 'off') = 'weekly'
		     )
		   )
		   AND COALESCE(sch.is_demo, FALSE) = FALSE
		   AND NOT (p.id = ANY($4::text[]))
		   AND NOT (stu.id = ANY($4::text[]))
		   AND (
		     existing_rep.id IS NULL
		     OR (
		       existing_rep.email_sent_at IS NULL
		       AND COALESCE(pcwes.enable_weekly_email_summary, np.enable_weekly_email_summary, 0) = 1
		       AND COALESCE(pcwes.weekly_email_frequency, np.weekly_email_frequency, 'off') = 'weekly'
		     )
		   )`

	scanCandidates := func(rows pgx.Rows) []WeeklyReportCandidate {
		defer rows.Close()
		items := make([]WeeklyReportCandidate, 0)
		for rows.Next() {
			var (
				c        WeeklyReportCandidate
				emailInt int
			)
			if scanErr := rows.Scan(
				&c.SchoolID, &c.SchoolName, &c.SchoolNameEn,
				&c.ParentUserID, &c.ParentEmail, &c.ParentName, &c.ParentNameEn,
				&c.PreferredLocale, &c.IsDemo,
				&c.StudentUserID, &c.StudentName, &c.StudentNameEn,
				&c.CronExpr, &c.Timezone,
				&emailInt, &c.WeeklyEmailFrequency,
				&c.ExistingReportID,
			); scanErr != nil {
				continue
			}
			c.EnableWeeklyEmailSummary = emailInt == 1
			items = append(items, c)
		}
		return items
	}

	if !cursor.isSetForWeek(weekStart, weekEnd) {
		rows, err := s.pool.Query(
			ctx,
			baseSelect+`
		 ORDER BY p.school_id ASC, p.id ASC, psl.student_user_id ASC
		 LIMIT $5`,
			weekStart, weekEnd, repository.DefaultParentWeeklyReportTemplate, demoUserIDs, limit,
		)
		if err != nil {
			return nil, err
		}
		return scanCandidates(rows), nil
	}

	// Primary keyset page strictly after cursor in deterministic (school_id, parent_user_id, student_user_id) order.
	rowsAfter, err := s.pool.Query(
		ctx,
		baseSelect+`
		   AND (p.school_id, p.id, psl.student_user_id) > ($5, $6, $7)
		 ORDER BY p.school_id ASC, p.id ASC, psl.student_user_id ASC
		 LIMIT $8`,
		weekStart, weekEnd, repository.DefaultParentWeeklyReportTemplate, demoUserIDs,
		cursor.SchoolID, cursor.ParentUserID, cursor.StudentUserID, limit,
	)
	if err != nil {
		return nil, err
	}
	out := scanCandidates(rowsAfter)
	if len(out) >= limit || ctx.Err() != nil {
		return out, nil
	}

	// Wrap around to the beginning up to and including the cursor so a single sweep still fills the batch without duplicates.
	remaining := limit - len(out)
	rowsWrap, err := s.pool.Query(
		ctx,
		baseSelect+`
		   AND (p.school_id, p.id, psl.student_user_id) <= ($5, $6, $7)
		 ORDER BY p.school_id ASC, p.id ASC, psl.student_user_id ASC
		 LIMIT $8`,
		weekStart, weekEnd, repository.DefaultParentWeeklyReportTemplate, demoUserIDs,
		cursor.SchoolID, cursor.ParentUserID, cursor.StudentUserID, remaining,
	)
	if err != nil {
		if len(out) > 0 {
			return out, nil
		}
		return nil, err
	}
	out = append(out, scanCandidates(rowsWrap)...)
	return out, nil
}

func weeklyReportDemoUserIDs() []string {
	ids := make([]string, 0, len(auth.DemoUserIDs))
	for id := range auth.DemoUserIDs {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

func (s *pgWeeklyReportStore) DispatchWeeklyReportReadyNotification(
	ctx context.Context,
	cand WeeklyReportCandidate,
	report repository.ParentWeeklyReportItem,
) {
	if s == nil || s.pool == nil {
		return
	}
	sid := strings.TrimSpace(cand.StudentUserID)
	var childPtr *string
	if sid != "" {
		childPtr = &sid
	}
	var entityPtr *string
	if rid := strings.TrimSpace(report.ID); rid != "" {
		entityPtr = &rid
	}
	period := strings.TrimSpace(report.WeekStart)
	if end := strings.TrimSpace(report.WeekEnd); end != "" && end != period {
		period = fmt.Sprintf("%s ~ %s", period, end)
	}
	bodyZh := fmt.Sprintf("统计周期 %s 的成长周报已自动为您生成，包含本周出勤、作业进展与家庭陪伴建议，支持生成链接转发家人。", period)
	bodyEn := fmt.Sprintf("Your child's growth report for %s is ready with weekly highlights and gentle home tips.", period)
	repository.DispatchNotifications(ctx, s.pool, []repository.NotificationInput{{
		SchoolID:       cand.SchoolID,
		UserID:         cand.ParentUserID,
		Role:           "parent",
		Category:       "agent",
		Severity:       "info",
		Title:          "孩子本周成长周报已生成",
		TitleEn:        "Weekly Child Growth Report Ready",
		Body:           bodyZh,
		BodyEn:         bodyEn,
		TargetView:     "weekly-reports",
		TargetEntityID: entityPtr,
		ChildStudentID: childPtr,
	}})
}

func (s *pgWeeklyReportStore) ClaimWeeklyReportEmailDelivery(ctx context.Context, reportID string) (bool, error) {
	if s == nil || s.pool == nil || strings.TrimSpace(reportID) == "" {
		return false, nil
	}
	var claimedID string
	err := s.pool.QueryRow(
		ctx,
		`UPDATE parent_weekly_reports
		 SET email_sent_at = NOW()
		 WHERE id = $1 AND email_sent_at IS NULL
		 RETURNING id`,
		strings.TrimSpace(reportID),
	).Scan(&claimedID)
	if err != nil {
		if err == pgx.ErrNoRows {
			return false, nil
		}
		return false, err
	}
	return claimedID != "", nil
}

func (s *pgWeeklyReportStore) ReleaseWeeklyReportEmailDelivery(ctx context.Context, reportID string) error {
	if s == nil || s.pool == nil || strings.TrimSpace(reportID) == "" {
		return nil
	}
	_, err := s.pool.Exec(
		ctx,
		`UPDATE parent_weekly_reports
		 SET email_sent_at = NULL
		 WHERE id = $1`,
		strings.TrimSpace(reportID),
	)
	return err
}

func (s *pgWeeklyReportStore) GetWeeklyReportByID(ctx context.Context, reportID string) (repository.ParentWeeklyReportItem, error) {
	if s == nil || s.pool == nil || strings.TrimSpace(reportID) == "" {
		return repository.ParentWeeklyReportItem{}, pgx.ErrNoRows
	}
	rep, err := repository.LoadParentWeeklyReportByID(ctx, s.pool, reportID)
	if err != nil {
		return repository.ParentWeeklyReportItem{}, err
	}
	return *rep, nil
}

// WeeklyReportSchedulerService periodically checks bound parent-student pairs and
// idempotently generates weekly growth reports with bounded concurrency, per-item timeouts,
// AI quota awareness, deterministic fallback, and cross-cycle fair cursor rotation.
type WeeklyReportSchedulerService struct {
	store             weeklyReportStore
	generator         weeklyReportGenerator
	quotaChecker      WeeklyReportQuotaChecker
	errorRecorder     observability.ErrorRecorder
	mailer            mail.Mailer
	appBaseURL        string
	batchLimit        int
	workerConcurrency int
	itemTimeout       time.Duration
	emailTimeout      time.Duration
	runBudget         time.Duration
	failureCooldown   time.Duration
	now               func() time.Time
	bgWg              sync.WaitGroup

	stateMu       sync.Mutex
	cursor        weeklyReportCursor
	failedUntil   map[string]time.Time
	sentEmailKeys map[string]struct{}
}

func NewWeeklyReportSchedulerService(pool *pgxpool.Pool, aiSvc *AIService) *WeeklyReportSchedulerService {
	var store weeklyReportStore
	if pool != nil {
		store = &pgWeeklyReportStore{pool: pool}
	}
	var gen weeklyReportGenerator
	if aiSvc != nil {
		gen = aiSvc
	}
	return &WeeklyReportSchedulerService{
		store:             store,
		generator:         gen,
		batchLimit:        defaultWeeklyReportBatchLimit,
		workerConcurrency: defaultWeeklyReportWorkerConcurrency,
		itemTimeout:       defaultWeeklyReportItemTimeout,
		emailTimeout:      defaultWeeklyReportEmailTimeout,
		runBudget:         defaultWeeklyReportRunBudget,
		failureCooldown:   defaultWeeklyReportFailureCooldown,
		now:               func() time.Time { return time.Now().UTC() },
		failedUntil:       make(map[string]time.Time),
		sentEmailKeys:     make(map[string]struct{}),
	}
}

func (s *WeeklyReportSchedulerService) SetQuotaChecker(fn WeeklyReportQuotaChecker) {
	if s != nil {
		s.quotaChecker = fn
	}
}

func (s *WeeklyReportSchedulerService) SetErrorRecorder(rec observability.ErrorRecorder) {
	if s != nil {
		s.errorRecorder = rec
	}
}

func (s *WeeklyReportSchedulerService) SetMailer(m mail.Mailer) {
	if s != nil {
		s.mailer = m
	}
}

func (s *WeeklyReportSchedulerService) SetAppBaseURL(baseURL string) {
	if s != nil {
		s.appBaseURL = strings.TrimSpace(baseURL)
	}
}

func (s *WeeklyReportSchedulerService) effectiveEmailTimeout() time.Duration {
	if s == nil || s.emailTimeout <= 0 {
		return defaultWeeklyReportEmailTimeout
	}
	return s.emailTimeout
}

// SetWorkerConcurrency configures the bounded worker pool size used by RunOnce.
func (s *WeeklyReportSchedulerService) SetWorkerConcurrency(limit int) {
	if s == nil {
		return
	}
	if limit <= 0 {
		limit = defaultWeeklyReportWorkerConcurrency
	}
	s.workerConcurrency = limit
}

// SetItemTimeout configures the per-candidate child context timeout (bounded by the outer run budget).
func (s *WeeklyReportSchedulerService) SetItemTimeout(d time.Duration) {
	if s == nil {
		return
	}
	if d <= 0 {
		d = defaultWeeklyReportItemTimeout
	}
	s.itemTimeout = d
}

func (s *WeeklyReportSchedulerService) effectiveBatchLimit() int {
	if s == nil || s.batchLimit <= 0 {
		return defaultWeeklyReportBatchLimit
	}
	return s.batchLimit
}

func (s *WeeklyReportSchedulerService) effectiveWorkerConcurrency() int {
	if s == nil || s.workerConcurrency <= 0 {
		return defaultWeeklyReportWorkerConcurrency
	}
	return s.workerConcurrency
}

func (s *WeeklyReportSchedulerService) effectiveItemTimeout() time.Duration {
	if s == nil || s.itemTimeout <= 0 {
		return defaultWeeklyReportItemTimeout
	}
	return s.itemTimeout
}

func (s *WeeklyReportSchedulerService) effectiveRunBudget() time.Duration {
	if s == nil || s.runBudget <= 0 {
		return defaultWeeklyReportRunBudget
	}
	return s.runBudget
}

func (s *WeeklyReportSchedulerService) effectiveFailureCooldown() time.Duration {
	if s == nil || s.failureCooldown <= 0 {
		return defaultWeeklyReportFailureCooldown
	}
	return s.failureCooldown
}

func (s *WeeklyReportSchedulerService) currentTime() time.Time {
	if s != nil && s.now != nil {
		return s.now()
	}
	return time.Now().UTC()
}

func weeklyReportCandidateKey(weekStart, weekEnd string, cand WeeklyReportCandidate) string {
	return weekStart + "|" + weekEnd + "|" + cand.SchoolID + "|" + cand.ParentUserID + "|" + cand.StudentUserID
}

func compareWeeklyReportCandidate(a, b WeeklyReportCandidate) int {
	if a.SchoolID != b.SchoolID {
		return strings.Compare(a.SchoolID, b.SchoolID)
	}
	if a.ParentUserID != b.ParentUserID {
		return strings.Compare(a.ParentUserID, b.ParentUserID)
	}
	return strings.Compare(a.StudentUserID, b.StudentUserID)
}

func compareCandidateWithCursor(cand WeeklyReportCandidate, cursor weeklyReportCursor) int {
	if cand.SchoolID != cursor.SchoolID {
		return strings.Compare(cand.SchoolID, cursor.SchoolID)
	}
	if cand.ParentUserID != cursor.ParentUserID {
		return strings.Compare(cand.ParentUserID, cursor.ParentUserID)
	}
	return strings.Compare(cand.StudentUserID, cursor.StudentUserID)
}

func (s *WeeklyReportSchedulerService) prepareSweepState(weekStart, weekEnd string, now time.Time) (weeklyReportCursor, int) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()

	if s.failedUntil == nil {
		s.failedUntil = make(map[string]time.Time)
	}
	weekPrefix := weekStart + "|" + weekEnd + "|"
	for k, expiry := range s.failedUntil {
		if !strings.HasPrefix(k, weekPrefix) || !now.Before(expiry) {
			delete(s.failedUntil, k)
		}
	}
	if s.cursor.WeekStart != weekStart || s.cursor.WeekEnd != weekEnd {
		s.cursor = weeklyReportCursor{WeekStart: weekStart, WeekEnd: weekEnd}
	}
	return s.cursor, len(s.failedUntil)
}

func (s *WeeklyReportSchedulerService) isCandidateInCooldown(weekStart, weekEnd string, cand WeeklyReportCandidate, now time.Time) bool {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	if s.failedUntil == nil {
		return false
	}
	expiry, ok := s.failedUntil[weeklyReportCandidateKey(weekStart, weekEnd, cand)]
	if !ok {
		return false
	}
	if !now.Before(expiry) {
		delete(s.failedUntil, weeklyReportCandidateKey(weekStart, weekEnd, cand))
		return false
	}
	return true
}

func (s *WeeklyReportSchedulerService) markCandidateFailed(weekStart, weekEnd string, cand WeeklyReportCandidate, now time.Time) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	if s.failedUntil == nil {
		s.failedUntil = make(map[string]time.Time)
	}
	s.failedUntil[weeklyReportCandidateKey(weekStart, weekEnd, cand)] = now.Add(s.effectiveFailureCooldown())
}

func (s *WeeklyReportSchedulerService) clearCandidateFailure(weekStart, weekEnd string, cand WeeklyReportCandidate) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	if s.failedUntil != nil {
		delete(s.failedUntil, weeklyReportCandidateKey(weekStart, weekEnd, cand))
	}
}

func (s *WeeklyReportSchedulerService) updateCursor(weekStart, weekEnd string, last *WeeklyReportCandidate) {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	if last == nil {
		s.cursor = weeklyReportCursor{WeekStart: weekStart, WeekEnd: weekEnd}
		return
	}
	s.cursor = weeklyReportCursor{
		WeekStart:     weekStart,
		WeekEnd:       weekEnd,
		SchoolID:      last.SchoolID,
		ParentUserID:  last.ParentUserID,
		StudentUserID: last.StudentUserID,
	}
}

func (s *WeeklyReportSchedulerService) selectCandidatesForRun(
	ctx context.Context,
	weekStart, weekEnd string,
	now time.Time,
	batchLimit int,
) ([]WeeklyReportCandidate, *WeeklyReportCandidate, error) {
	cursor, activeCooldowns := s.prepareSweepState(weekStart, weekEnd, now)
	fetchLimit := batchLimit
	if activeCooldowns > 0 {
		fetchLimit += activeCooldowns
		if maxFetch := batchLimit * 3; fetchLimit > maxFetch {
			fetchLimit = maxFetch
		}
	}

	var raw []WeeklyReportCandidate
	var err error
	usedCursorStore := false
	if cs, ok := s.store.(cursorWeeklyReportStore); ok {
		usedCursorStore = true
		raw, err = cs.ListMissingWeeklyReportCandidatesAfter(ctx, weekStart, weekEnd, cursor, fetchLimit)
	} else {
		raw, err = s.store.ListMissingWeeklyReportCandidates(ctx, weekStart, weekEnd, fetchLimit)
	}
	if err != nil {
		return nil, nil, err
	}
	if len(raw) == 0 {
		s.updateCursor(weekStart, weekEnd, nil)
		return nil, nil, nil
	}

	ordered := make([]WeeklyReportCandidate, len(raw))
	copy(ordered, raw)
	if !usedCursorStore {
		// Sort deterministically by (SchoolID, ParentUserID, StudentUserID) and rotate past the cursor.
		sort.Slice(ordered, func(i, j int) bool {
			return compareWeeklyReportCandidate(ordered[i], ordered[j]) < 0
		})
		if cursor.isSetForWeek(weekStart, weekEnd) {
			startIdx := 0
			for i, cand := range ordered {
				if compareCandidateWithCursor(cand, cursor) > 0 {
					startIdx = i
					break
				}
			}
			if startIdx > 0 {
				ordered = append(ordered[startIdx:], ordered[:startIdx]...)
			}
		}
	}

	selected := make([]WeeklyReportCandidate, 0, min(batchLimit, len(ordered)))
	for _, cand := range ordered {
		if len(selected) >= batchLimit {
			break
		}
		if !isWeeklyReportScheduleDue(cand.CronExpr, cand.Timezone, now, defaultWeeklyReportGraceWait) {
			continue
		}
		if s.isCandidateInCooldown(weekStart, weekEnd, cand, now) {
			continue
		}
		selected = append(selected, cand)
	}

	// If every returned candidate was skipped due to schedule gating or cooldown, remember the tail of raw so the cursor still advances.
	var fallbackCursorTail *WeeklyReportCandidate
	if len(selected) == 0 && len(ordered) > 0 {
		tail := ordered[len(ordered)-1]
		fallbackCursorTail = &tail
	}
	return selected, fallbackCursorTail, nil
}

type weeklyCronSchedule struct {
	minutes [60]bool
	hours   [24]bool
	doms    [32]bool // 1..31
	months  [13]bool // 1..12
	dows    [7]bool  // 0..6 (Sunday=0)
	domWild bool
	dowWild bool
}

func (s *weeklyCronSchedule) matchesDay(t time.Time) bool {
	domMatch := s.doms[t.Day()]
	dowMatch := s.dows[int(t.Weekday())]
	if !s.domWild && !s.dowWild {
		return domMatch || dowMatch
	}
	return domMatch && dowMatch
}

func parseWeeklyCronExpr(expr string) (*weeklyCronSchedule, error) {
	fields := strings.Fields(strings.TrimSpace(expr))
	if len(fields) != 5 {
		return nil, fmt.Errorf("invalid cron expression %q: expected 5 fields", expr)
	}
	s := &weeklyCronSchedule{}

	minVals, _, err := parseWeeklyCronField(fields[0], 0, 59, false)
	if err != nil {
		return nil, err
	}
	for _, v := range minVals {
		s.minutes[v] = true
	}

	hourVals, _, err := parseWeeklyCronField(fields[1], 0, 23, false)
	if err != nil {
		return nil, err
	}
	for _, v := range hourVals {
		s.hours[v] = true
	}

	domVals, domWild, err := parseWeeklyCronField(fields[2], 1, 31, false)
	if err != nil {
		return nil, err
	}
	s.domWild = domWild
	for _, v := range domVals {
		s.doms[v] = true
	}

	monthVals, _, err := parseWeeklyCronField(fields[3], 1, 12, false)
	if err != nil {
		return nil, err
	}
	for _, v := range monthVals {
		s.months[v] = true
	}

	dowVals, dowWild, err := parseWeeklyCronField(fields[4], 0, 7, true)
	if err != nil {
		return nil, err
	}
	s.dowWild = dowWild
	for _, v := range dowVals {
		s.dows[v%7] = true
	}

	return s, nil
}

func parseWeeklyCronField(field string, minVal, maxVal int, isDOW bool) ([]int, bool, error) {
	if field == "" {
		return nil, false, fmt.Errorf("empty cron field")
	}
	isWild := field == "*"
	seen := make(map[int]struct{})
	var out []int

	for part := range strings.SplitSeq(field, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			return nil, false, fmt.Errorf("empty list element")
		}
		step := 1
		rangePart := part
		if strings.Contains(part, "/") {
			pieces := strings.Split(part, "/")
			if len(pieces) != 2 {
				return nil, false, fmt.Errorf("invalid step syntax %q", part)
			}
			parsedStep, err := strconv.Atoi(strings.TrimSpace(pieces[1]))
			if err != nil || parsedStep <= 0 {
				return nil, false, fmt.Errorf("invalid step value %q", pieces[1])
			}
			step = parsedStep
			rangePart = strings.TrimSpace(pieces[0])
		}

		var start, end int
		switch {
		case rangePart == "*":
			start = minVal
			end = maxVal
			if isDOW {
				end = 6
			}
		case strings.Contains(rangePart, "-"):
			bounds := strings.Split(rangePart, "-")
			if len(bounds) != 2 {
				return nil, false, fmt.Errorf("invalid range %q", rangePart)
			}
			sVal, err := strconv.Atoi(strings.TrimSpace(bounds[0]))
			if err != nil {
				return nil, false, fmt.Errorf("invalid range start %q", bounds[0])
			}
			eVal, err := strconv.Atoi(strings.TrimSpace(bounds[1]))
			if err != nil {
				return nil, false, fmt.Errorf("invalid range end %q", bounds[1])
			}
			if sVal < minVal || sVal > maxVal || eVal < minVal || eVal > maxVal || sVal > eVal {
				return nil, false, fmt.Errorf("range %q out of bounds [%d..%d]", rangePart, minVal, maxVal)
			}
			start, end = sVal, eVal
		default:
			val, err := strconv.Atoi(rangePart)
			if err != nil || val < minVal || val > maxVal {
				return nil, false, fmt.Errorf("value %q out of bounds [%d..%d]", rangePart, minVal, maxVal)
			}
			start, end = val, val
		}

		for v := start; v <= end; v += step {
			norm := v
			if isDOW {
				norm = v % 7
			}
			if _, ok := seen[norm]; !ok {
				seen[norm] = struct{}{}
				out = append(out, norm)
			}
		}
	}

	if len(out) == 0 {
		return nil, false, fmt.Errorf("cron field %q matched no values", field)
	}
	return out, isWild, nil
}

func defaultShanghaiLocation() *time.Location {
	loc, err := time.LoadLocation(defaultWeeklyReportTimezone)
	if err != nil {
		return time.FixedZone("CST", 8*3600)
	}
	return loc
}

func loadWeeklyReportLocation(raw string) (string, *time.Location, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return defaultWeeklyReportTimezone, defaultShanghaiLocation(), true
	}
	loc, err := time.LoadLocation(trimmed)
	if err != nil {
		return defaultWeeklyReportTimezone, defaultShanghaiLocation(), false
	}
	return trimmed, loc, true
}

func resolveWeeklyReportTimezone(raw string) (string, *time.Location) {
	name, loc, _ := loadWeeklyReportLocation(raw)
	return name, loc
}

// isWeeklyReportScheduleDue reports whether `now` has reached the candidate's scheduled weekly
// trigger time for the current Monday..Sunday week plus `grace` (to avoid racing the primary
// agent workflow scheduler loop). Invalid cron_expr or timezone safely falls back to
// Asia/Shanghai every Friday 19:00 (+ grace).
func isWeeklyReportScheduleDue(cronExpr, timezone string, now time.Time, grace time.Duration) bool {
	if grace < 0 {
		grace = 0
	}
	_, loc, tzValid := loadWeeklyReportLocation(timezone)
	sched, cronErr := parseWeeklyCronExpr(cronExpr)
	if !tzValid || cronErr != nil {
		loc = defaultShanghaiLocation()
		sched, _ = parseWeeklyCronExpr(defaultWeeklyReportCronExpr)
	}

	localNow := now.In(loc)
	weekday := int(localNow.Weekday())
	if weekday == 0 {
		weekday = 7 // Sunday -> 7
	}
	weekStartLocal := time.Date(localNow.Year(), localNow.Month(), localNow.Day()-(weekday-1), 0, 0, 0, 0, loc)

	firstHour := -1
	for h := range 24 {
		if sched.hours[h] {
			firstHour = h
			break
		}
	}
	firstMinute := -1
	for m := range 60 {
		if sched.minutes[m] {
			firstMinute = m
			break
		}
	}
	if firstHour < 0 || firstMinute < 0 {
		return false
	}

	for d := range 7 {
		day := weekStartLocal.AddDate(0, 0, d)
		if !sched.months[int(day.Month())] {
			continue
		}
		if !sched.matchesDay(day) {
			continue
		}
		target := time.Date(day.Year(), day.Month(), day.Day(), firstHour, firstMinute, 0, 0, loc)
		return !localNow.Before(target.Add(grace))
	}
	return false
}

// ComputeWeeklyReportWindow returns the Monday..Sunday YYYY-MM-DD window for the given UTC timestamp
// evaluated in Asia/Shanghai (fallback UTC+8) so weekly sweeps align cleanly with K12 school weeks.
func ComputeWeeklyReportWindow(now time.Time) (weekStart string, weekEnd string) {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		loc = time.FixedZone("CST", 8*3600)
	}
	local := now.In(loc)
	weekday := int(local.Weekday())
	if weekday == 0 {
		weekday = 7 // Sunday -> 7
	}
	monday := local.AddDate(0, 0, -(weekday - 1))
	sunday := monday.AddDate(0, 0, 6)
	return monday.Format("2006-01-02"), sunday.Format("2006-01-02")
}

// RunOnce scans bound parent-student pairs lacking a report for the target week and generates
// each missing report once (idempotent) via a bounded concurrent worker pool, deriving an
// independent child timeout per candidate and falling back to deterministic rule-based summary
// if AI quota is exceeded, external AI providers fail, or a single candidate times out.
func (s *WeeklyReportSchedulerService) RunOnce(ctx context.Context, now time.Time) (WeeklyReportRunSummary, error) {
	weekStart, weekEnd := ComputeWeeklyReportWindow(now)
	summary := WeeklyReportRunSummary{
		WeekStart: weekStart,
		WeekEnd:   weekEnd,
	}
	if s == nil || s.store == nil || s.generator == nil {
		return summary, nil
	}

	batchLimit := s.effectiveBatchLimit()
	candidates, fallbackCursorTail, err := s.selectCandidatesForRun(ctx, weekStart, weekEnd, now, batchLimit)
	if err != nil {
		return summary, err
	}
	if len(candidates) == 0 {
		if fallbackCursorTail != nil {
			s.updateCursor(weekStart, weekEnd, fallbackCursorTail)
		}
		return summary, nil
	}
	summary.Scanned = len(candidates)

	concurrency := s.effectiveWorkerConcurrency()
	itemTimeout := s.effectiveItemTimeout()

	// Use SafeGroup (backed by golang.org/x/sync/errgroup without context cancellation on subtask errors)
	// so worker concurrency is strictly bounded, sibling tasks are isolated, and unexpected panics are recovered.
	sg := observability.NewSafeGroup(ctx, "weekly_report_scheduler").SetRecorder(s.errorRecorder)
	sg.SetLimit(concurrency)

	var (
		generatedCount       atomic.Int64
		fallbackUsedCount    atomic.Int64
		skippedOrFailedCount atomic.Int64
		emailSentCount       atomic.Int64
		emailFailedCount     atomic.Int64
		lastDispatched       *WeeklyReportCandidate
	)

	for i := range candidates {
		if ctx.Err() != nil {
			break
		}
		cand := candidates[i]
		candCopy := cand
		lastDispatched = &candCopy

		sg.Go(func() error {
			if ctx.Err() != nil {
				return nil
			}
			completed := false
			defer func() {
				if !completed {
					skippedOrFailedCount.Add(1)
					if ctx.Err() == nil {
						s.markCandidateFailed(weekStart, weekEnd, cand, now)
					}
				}
			}()

			if existingID := strings.TrimSpace(cand.ExistingReportID); existingID != "" {
				existingReport := repository.ParentWeeklyReportItem{
					ID:            existingID,
					StudentUserID: cand.StudentUserID,
					ParentUserID:  cand.ParentUserID,
					WeekStart:     weekStart,
					WeekEnd:       weekEnd,
				}
				if loader, ok := s.store.(weeklyReportExistingLoader); ok {
					loadCtx, loadCancel := context.WithTimeout(ctx, itemTimeout)
					loaded, loadErr := loader.GetWeeklyReportByID(loadCtx, existingID)
					loadCancel()
					if loadErr != nil {
						completed = true
						skippedOrFailedCount.Add(1)
						if ctx.Err() == nil {
							s.markCandidateFailed(weekStart, weekEnd, cand, now)
						}
						slog.WarnContext(ctx, "weekly_report_scheduler_existing_load_failed",
							slog.String("school_id", cand.SchoolID),
							slog.String("parent_id", cand.ParentUserID),
							slog.String("student_id", cand.StudentUserID),
							slog.String("report_id", existingID),
							slog.String("error", loadErr.Error()),
						)
						return nil
					}
					existingReport = loaded
				}
				completed = true
				switch s.maybeSendWeeklyReportEmail(ctx, weekStart, weekEnd, cand, existingReport) {
				case weeklyEmailSent:
					s.clearCandidateFailure(weekStart, weekEnd, cand)
					emailSentCount.Add(1)
				case weeklyEmailFailed:
					if ctx.Err() == nil {
						s.markCandidateFailed(weekStart, weekEnd, cand, now)
					}
					emailFailedCount.Add(1)
				default:
					s.clearCandidateFailure(weekStart, weekEnd, cand)
				}
				return nil
			}

			parent := &auth.AuthUser{
				ID:              cand.ParentUserID,
				SchoolID:        cand.SchoolID,
				Role:            "parent",
				DisplayName:     cand.ParentName,
				DisplayNameEn:   cand.ParentNameEn,
				PreferredLocale: cand.PreferredLocale,
				IsDemo:          cand.IsDemo,
			}
			locale := "zh-CN"
			if strings.EqualFold(strings.TrimSpace(cand.PreferredLocale), "en") {
				locale = "en"
			}

			forceDeterministic := false
			if s.quotaChecker != nil {
				quotaCtx, quotaCancel := context.WithTimeout(ctx, itemTimeout)
				qErr := s.quotaChecker(quotaCtx, parent, "parent.weekly_report.scheduled")
				quotaCancel()
				if ctx.Err() != nil {
					completed = true
					return nil
				}
				if qErr != nil {
					forceDeterministic = true
				}
			}

			callMeta := ai.CallMeta{
				SchoolID: cand.SchoolID,
				UserID:   cand.ParentUserID,
				Role:     "parent",
				Endpoint: "parent.weekly_report.scheduled",
				IsDemo:   cand.IsDemo,
			}
			resolvedTZ, _ := resolveWeeklyReportTimezone(cand.Timezone)
			in := GenerateWeeklyReportInput{
				RequestProviderConfig: ai.RequestProviderConfig{Locale: locale},
				WeekStart:             weekStart,
				WeekEnd:               weekEnd,
				Timezone:              resolvedTZ,
			}

			attemptCtx, attemptCancel := context.WithTimeout(ctx, itemTimeout)
			genCtx := ai.WithCallMeta(attemptCtx, callMeta)
			if forceDeterministic {
				genCtx = ai.WithForceMock(genCtx)
			}
			report, genErr := s.generator.GenerateParentWeeklyReport(genCtx, parent, cand.StudentUserID, in)
			attemptCancel()

			if genErr != nil && !forceDeterministic && ctx.Err() == nil {
				// External AI unavailable or per-item timeout exceeded: degrade to deterministic rule-based summary
				// using a fresh child timeout derived from the outer run budget context.
				forceDeterministic = true
				fallbackCtx, fallbackCancel := context.WithTimeout(ctx, itemTimeout)
				fallbackGenCtx := ai.WithForceMock(ai.WithCallMeta(fallbackCtx, callMeta))
				report, genErr = s.generator.GenerateParentWeeklyReport(fallbackGenCtx, parent, cand.StudentUserID, in)
				fallbackCancel()
			}
			if genErr != nil {
				completed = true
				skippedOrFailedCount.Add(1)
				if ctx.Err() == nil {
					s.markCandidateFailed(weekStart, weekEnd, cand, now)
				}
				slog.WarnContext(ctx, "weekly_report_scheduler_item_failed",
					slog.String("school_id", cand.SchoolID),
					slog.String("parent_id", cand.ParentUserID),
					slog.String("student_id", cand.StudentUserID),
					slog.String("error", genErr.Error()),
				)
				return nil
			}

			completed = true
			s.clearCandidateFailure(weekStart, weekEnd, cand)
			generatedCount.Add(1)
			if forceDeterministic || report.UsedFallback {
				fallbackUsedCount.Add(1)
			}
			if ctx.Err() == nil {
				notifyCtx, notifyCancel := context.WithTimeout(ctx, itemTimeout)
				s.store.DispatchWeeklyReportReadyNotification(notifyCtx, cand, report)
				notifyCancel()

				switch s.maybeSendWeeklyReportEmail(ctx, weekStart, weekEnd, cand, report) {
				case weeklyEmailSent:
					emailSentCount.Add(1)
				case weeklyEmailFailed:
					emailFailedCount.Add(1)
				}
			}
			return nil
		})
	}

	// Wait for all in-flight worker goroutines to exit cleanly; any recovered panic is already logged & recorded by SafeGroup.
	_ = sg.Wait()

	if lastDispatched != nil {
		s.updateCursor(weekStart, weekEnd, lastDispatched)
	}

	summary.Generated = int(generatedCount.Load())
	summary.FallbackUsed = int(fallbackUsedCount.Load())
	summary.SkippedOrFailed = int(skippedOrFailedCount.Load())
	summary.EmailSent = int(emailSentCount.Load())
	summary.EmailFailed = int(emailFailedCount.Load())
	return summary, nil
}

type weeklyEmailOutcome int

const (
	weeklyEmailSkipped weeklyEmailOutcome = iota
	weeklyEmailSent
	weeklyEmailFailed
)

func (s *WeeklyReportSchedulerService) claimWeeklyEmailDelivery(
	ctx context.Context,
	weekStart, weekEnd string,
	cand WeeklyReportCandidate,
	report repository.ParentWeeklyReportItem,
) (claimed bool, key string, useStore bool, err error) {
	reportID := strings.TrimSpace(report.ID)
	key = weekStart + "|" + weekEnd + "|" + cand.SchoolID + "|" + cand.ParentUserID + "|" + cand.StudentUserID
	if reportID != "" {
		if idempStore, ok := s.store.(weeklyReportEmailIdempotencyStore); ok {
			okClaim, claimErr := idempStore.ClaimWeeklyReportEmailDelivery(ctx, reportID)
			return okClaim, reportID, true, claimErr
		}
	}
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	if s.sentEmailKeys == nil {
		s.sentEmailKeys = make(map[string]struct{})
	}
	if _, exists := s.sentEmailKeys[key]; exists {
		return false, key, false, nil
	}
	s.sentEmailKeys[key] = struct{}{}
	return true, key, false, nil
}

func (s *WeeklyReportSchedulerService) releaseWeeklyEmailDelivery(ctx context.Context, key string, useStore bool) {
	if useStore {
		if idempStore, ok := s.store.(weeklyReportEmailIdempotencyStore); ok {
			releaseCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
			defer cancel()
			_ = idempStore.ReleaseWeeklyReportEmailDelivery(releaseCtx, key)
		}
		return
	}
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	delete(s.sentEmailKeys, key)
}

func (s *WeeklyReportSchedulerService) maybeSendWeeklyReportEmail(
	ctx context.Context,
	weekStart, weekEnd string,
	cand WeeklyReportCandidate,
	report repository.ParentWeeklyReportItem,
) weeklyEmailOutcome {
	if s == nil || s.mailer == nil || !s.mailer.IsConfigured() {
		return weeklyEmailSkipped
	}
	if !cand.EnableWeeklyEmailSummary || !strings.EqualFold(strings.TrimSpace(cand.WeeklyEmailFrequency), "weekly") {
		return weeklyEmailSkipped
	}
	_, parentIsDemo := auth.DemoUserIDs[cand.ParentUserID]
	_, studentIsDemo := auth.DemoUserIDs[cand.StudentUserID]
	if cand.IsDemo || parentIsDemo || studentIsDemo {
		return weeklyEmailSkipped
	}
	email := strings.TrimSpace(cand.ParentEmail)
	if !mail.IsDeliverableParentEmail(email) {
		return weeklyEmailSkipped
	}

	claimCtx, claimCancel := context.WithTimeout(ctx, 5*time.Second)
	claimed, claimKey, useStore, claimErr := s.claimWeeklyEmailDelivery(claimCtx, weekStart, weekEnd, cand, report)
	claimCancel()
	if claimErr != nil {
		slog.WarnContext(ctx, "weekly_report_email_claim_failed",
			slog.String("school_id", cand.SchoolID),
			slog.String("parent_id", cand.ParentUserID),
			slog.String("student_id", cand.StudentUserID),
			slog.String("error", claimErr.Error()),
		)
		return weeklyEmailFailed
	}
	if !claimed {
		return weeklyEmailSkipped
	}

	locale := "zh-CN"
	if strings.EqualFold(strings.TrimSpace(cand.PreferredLocale), "en") {
		locale = "en"
	}
	isEnglish := locale == "en"
	parentName := strings.TrimSpace(cand.ParentName)
	childName := strings.TrimSpace(cand.StudentName)
	schoolName := strings.TrimSpace(cand.SchoolName)
	if isEnglish {
		if strings.TrimSpace(cand.ParentNameEn) != "" {
			parentName = strings.TrimSpace(cand.ParentNameEn)
		}
		if strings.TrimSpace(cand.StudentNameEn) != "" {
			childName = strings.TrimSpace(cand.StudentNameEn)
		}
		if strings.TrimSpace(cand.SchoolNameEn) != "" {
			schoolName = strings.TrimSpace(cand.SchoolNameEn)
		}
	}

	repStart := strings.TrimSpace(report.WeekStart)
	if repStart == "" {
		repStart = weekStart
	}
	repEnd := strings.TrimSpace(report.WeekEnd)
	if repEnd == "" {
		repEnd = weekEnd
	}
	msg := mail.BuildParentWeeklySummaryMessage(mail.ParentWeeklySummaryEmailParams{
		To:                   email,
		ParentName:           parentName,
		ChildName:            childName,
		SchoolName:           schoolName,
		WeekStart:            repStart,
		WeekEnd:              repEnd,
		Locale:               locale,
		Summary:              report.Summary,
		Highlights:           report.Highlights,
		AttentionItems:       report.WeakPoints,
		ParentTips:           report.ParentTips,
		AttendanceRate:       extractMetricInt(report.MetricsSnapshot, "attendanceRate"),
		CompletedAssignments: extractMetricInt(report.MetricsSnapshot, "completedAssignments"),
		TotalAssignments:     extractMetricInt(report.MetricsSnapshot, "totalAssignments"),
		ReportURL:            mail.BuildParentWeeklyReportURL(s.appBaseURL, cand.StudentUserID, report.ID),
	})

	emailCtx, emailCancel := context.WithTimeout(ctx, s.effectiveEmailTimeout())
	sendErr := s.mailer.Send(emailCtx, msg)
	emailCancel()
	if sendErr != nil {
		s.releaseWeeklyEmailDelivery(ctx, claimKey, useStore)
		slog.WarnContext(ctx, "weekly_report_email_delivery_failed",
			slog.String("school_id", cand.SchoolID),
			slog.String("parent_id", cand.ParentUserID),
			slog.String("student_id", cand.StudentUserID),
			slog.String("report_id", report.ID),
			slog.String("email", mail.MaskEmail(email)),
			slog.String("provider", s.mailer.Provider()),
			slog.String("error", sendErr.Error()),
		)
		if s.errorRecorder != nil {
			s.errorRecorder.RecordBackendError(ctx, observability.ServerErrorRecord{
				SchoolID:   cand.SchoolID,
				ErrorType:  "weekly_report_email_delivery_failed",
				Message:    sendErr.Error(),
				Route:      "scheduler/weekly_report_email",
				Role:       "parent",
				HTTPStatus: 502,
				Metadata: map[string]any{
					"provider":  s.mailer.Provider(),
					"reportId":  report.ID,
					"studentId": cand.StudentUserID,
					"email":     mail.MaskEmail(email),
				},
			})
		}
		return weeklyEmailFailed
	}

	slog.InfoContext(ctx, "weekly_report_email_delivered",
		slog.String("school_id", cand.SchoolID),
		slog.String("parent_id", cand.ParentUserID),
		slog.String("student_id", cand.StudentUserID),
		slog.String("report_id", report.ID),
		slog.String("email", mail.MaskEmail(email)),
		slog.String("locale", locale),
		slog.String("provider", s.mailer.Provider()),
	)
	return weeklyEmailSent
}

// StartLoop launches the background weekly report scheduler ticker bound to ctx for graceful shutdown.
func (s *WeeklyReportSchedulerService) StartLoop(ctx context.Context, interval time.Duration) {
	if s == nil || s.store == nil || s.generator == nil {
		return
	}
	if interval <= 0 {
		interval = defaultWeeklyReportScanInterval
	}
	s.bgWg.Add(1)
	observability.SafeGo(ctx, "weekly_report_scheduler_loop", observability.ErrorRecorderFunc(func(errCtx context.Context, rec observability.ServerErrorRecord) {
		if s.errorRecorder != nil {
			s.errorRecorder.RecordBackendError(errCtx, rec)
		}
	}), func() {
		defer s.bgWg.Done()
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if ctx.Err() != nil {
					return
				}
				runCtx, cancel := context.WithTimeout(ctx, s.effectiveRunBudget())
				if res, err := s.RunOnce(runCtx, s.currentTime()); err != nil && ctx.Err() == nil {
					slog.WarnContext(ctx, "weekly_report_scheduler_tick_failed", slog.String("error", err.Error()))
				} else if res.Generated > 0 || res.EmailSent > 0 {
					slog.InfoContext(ctx, "weekly_report_scheduler_tick_completed",
						slog.String("week_start", res.WeekStart),
						slog.String("week_end", res.WeekEnd),
						slog.Int("generated", res.Generated),
						slog.Int("fallback_used", res.FallbackUsed),
						slog.Int("skipped_or_failed", res.SkippedOrFailed),
						slog.Int("email_sent", res.EmailSent),
						slog.Int("email_failed", res.EmailFailed),
					)
				}
				cancel()
			}
		}
	})
}

// Shutdown waits for the background weekly report loop (and all in-flight workers) to exit cleanly.
func (s *WeeklyReportSchedulerService) Shutdown(ctx context.Context) error {
	if s == nil {
		return nil
	}
	done := make(chan struct{})
	go func() {
		s.bgWg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
