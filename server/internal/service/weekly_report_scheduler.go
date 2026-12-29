package service

import (
	"context"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	defaultWeeklyReportScanInterval      = 1 * time.Hour
	defaultWeeklyReportRunBudget         = 90 * time.Second
	defaultWeeklyReportBatchLimit        = 50
	defaultWeeklyReportWorkerConcurrency = 6
	defaultWeeklyReportItemTimeout       = 18 * time.Second
	defaultWeeklyReportFailureCooldown   = 2 * time.Hour
)

// WeeklyReportCandidate represents a linked (parent, student) pair eligible for weekly report generation.
type WeeklyReportCandidate struct {
	SchoolID        string
	ParentUserID    string
	ParentName      string
	ParentNameEn    string
	PreferredLocale string
	IsDemo          bool
	StudentUserID   string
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

	const baseSelect = `SELECT p.school_id, p.id, p.display_name, COALESCE(p.display_name_en, ''),
		        COALESCE(p.preferred_locale, 'zh-CN'), COALESCE(p.is_demo, FALSE), psl.student_user_id
		 FROM parent_student_links psl
		 JOIN users p ON p.id = psl.parent_user_id
		 JOIN users stu ON stu.id = psl.student_user_id
		 LEFT JOIN notification_preferences np ON np.user_id = p.id
		 WHERE p.role = 'parent'
		   AND p.status = 'active'
		   AND stu.status = 'active'
		   AND COALESCE(np.enable_announcement_alerts, 1) = 1
		   AND NOT EXISTS (
		     SELECT 1 FROM parent_weekly_reports r
		     WHERE r.student_user_id = psl.student_user_id
		       AND r.parent_user_id = p.id
		       AND r.week_start = $1
		       AND r.week_end = $2
		   )`

	scanCandidates := func(rows pgx.Rows) []WeeklyReportCandidate {
		defer rows.Close()
		items := make([]WeeklyReportCandidate, 0)
		for rows.Next() {
			var c WeeklyReportCandidate
			if scanErr := rows.Scan(
				&c.SchoolID, &c.ParentUserID, &c.ParentName, &c.ParentNameEn,
				&c.PreferredLocale, &c.IsDemo, &c.StudentUserID,
			); scanErr != nil {
				continue
			}
			items = append(items, c)
		}
		return items
	}

	if !cursor.isSetForWeek(weekStart, weekEnd) {
		rows, err := s.pool.Query(
			ctx,
			baseSelect+`
		 ORDER BY p.school_id ASC, p.id ASC, psl.student_user_id ASC
		 LIMIT $3`,
			weekStart, weekEnd, limit,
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
		   AND (p.school_id, p.id, psl.student_user_id) > ($3, $4, $5)
		 ORDER BY p.school_id ASC, p.id ASC, psl.student_user_id ASC
		 LIMIT $6`,
		weekStart, weekEnd, cursor.SchoolID, cursor.ParentUserID, cursor.StudentUserID, limit,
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
		   AND (p.school_id, p.id, psl.student_user_id) <= ($3, $4, $5)
		 ORDER BY p.school_id ASC, p.id ASC, psl.student_user_id ASC
		 LIMIT $6`,
		weekStart, weekEnd, cursor.SchoolID, cursor.ParentUserID, cursor.StudentUserID, remaining,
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

// WeeklyReportSchedulerService periodically checks bound parent-student pairs and
// idempotently generates weekly growth reports with bounded concurrency, per-item timeouts,
// AI quota awareness, deterministic fallback, and cross-cycle fair cursor rotation.
type WeeklyReportSchedulerService struct {
	store             weeklyReportStore
	generator         weeklyReportGenerator
	quotaChecker      WeeklyReportQuotaChecker
	errorRecorder     observability.ErrorRecorder
	batchLimit        int
	workerConcurrency int
	itemTimeout       time.Duration
	runBudget         time.Duration
	failureCooldown   time.Duration
	now               func() time.Time
	bgWg              sync.WaitGroup

	stateMu     sync.Mutex
	cursor      weeklyReportCursor
	failedUntil map[string]time.Time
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
		runBudget:         defaultWeeklyReportRunBudget,
		failureCooldown:   defaultWeeklyReportFailureCooldown,
		now:               func() time.Time { return time.Now().UTC() },
		failedUntil:       make(map[string]time.Time),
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

// SetBatchLimit configures the maximum number of candidates processed in a single RunOnce sweep.
func (s *WeeklyReportSchedulerService) SetBatchLimit(limit int) {
	if s == nil {
		return
	}
	if limit <= 0 {
		limit = defaultWeeklyReportBatchLimit
	}
	s.batchLimit = limit
}

// SetFailureCooldown configures how long a failed candidate is skipped before retry in subsequent sweeps.
func (s *WeeklyReportSchedulerService) SetFailureCooldown(d time.Duration) {
	if s == nil {
		return
	}
	if d <= 0 {
		d = defaultWeeklyReportFailureCooldown
	}
	s.failureCooldown = d
}

// SetRunBudget configures the outer timeout budget for each scheduled RunOnce tick in StartLoop.
func (s *WeeklyReportSchedulerService) SetRunBudget(d time.Duration) {
	if s == nil {
		return
	}
	if d <= 0 {
		d = defaultWeeklyReportRunBudget
	}
	s.runBudget = d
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
		if s.isCandidateInCooldown(weekStart, weekEnd, cand, now) {
			continue
		}
		selected = append(selected, cand)
	}

	// If every returned candidate was skipped due to cooldown, remember the tail of raw so the cursor still advances.
	var fallbackCursorTail *WeeklyReportCandidate
	if len(selected) == 0 && len(ordered) > 0 {
		tail := ordered[len(ordered)-1]
		fallbackCursorTail = &tail
	}
	return selected, fallbackCursorTail, nil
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
			in := GenerateWeeklyReportInput{
				RequestProviderConfig: ai.RequestProviderConfig{Locale: locale},
				WeekStart:             weekStart,
				WeekEnd:               weekEnd,
				Timezone:              "Asia/Shanghai",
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
	return summary, nil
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
				} else if res.Generated > 0 {
					slog.InfoContext(ctx, "weekly_report_scheduler_tick_completed",
						slog.String("week_start", res.WeekStart),
						slog.String("week_end", res.WeekEnd),
						slog.Int("generated", res.Generated),
						slog.Int("fallback_used", res.FallbackUsed),
						slog.Int("skipped_or_failed", res.SkippedOrFailed),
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
