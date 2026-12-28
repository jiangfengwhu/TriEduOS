package service

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	defaultWeeklyReportScanInterval = 1 * time.Hour
	defaultWeeklyReportRunBudget    = 90 * time.Second
	defaultWeeklyReportBatchLimit   = 50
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

type weeklyReportStore interface {
	ListMissingWeeklyReportCandidates(ctx context.Context, weekStart, weekEnd string, limit int) ([]WeeklyReportCandidate, error)
	DispatchWeeklyReportReadyNotification(ctx context.Context, cand WeeklyReportCandidate, report repository.ParentWeeklyReportItem)
}

type weeklyReportGenerator interface {
	GenerateParentWeeklyReport(ctx context.Context, parent *auth.AuthUser, studentID string, in GenerateWeeklyReportInput) (repository.ParentWeeklyReportItem, error)
}

// WeeklyReportQuotaChecker checks whether background AI generation is allowed for a given user/school.
// When it returns an error, the scheduler falls back to deterministic rule-based summary via ai.WithForceMock.
type WeeklyReportQuotaChecker func(ctx context.Context, user *auth.AuthUser, endpoint string) error

// WeeklyReportRunSummary summarizes a single scheduler sweep.
type WeeklyReportRunSummary struct {
	WeekStart        string
	WeekEnd          string
	Scanned          int
	Generated        int
	FallbackUsed     int
	SkippedOrFailed  int
}

type pgWeeklyReportStore struct {
	pool *pgxpool.Pool
}

func (s *pgWeeklyReportStore) ListMissingWeeklyReportCandidates(
	ctx context.Context,
	weekStart, weekEnd string,
	limit int,
) ([]WeeklyReportCandidate, error) {
	if s == nil || s.pool == nil {
		return nil, nil
	}
	if limit <= 0 {
		limit = defaultWeeklyReportBatchLimit
	}
	rows, err := s.pool.Query(
		ctx,
		`SELECT p.school_id, p.id, p.display_name, COALESCE(p.display_name_en, ''),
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
		   )
		 ORDER BY psl.is_primary DESC, p.created_at ASC
		 LIMIT $3`,
		weekStart, weekEnd, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]WeeklyReportCandidate, 0)
	for rows.Next() {
		var c WeeklyReportCandidate
		if scanErr := rows.Scan(
			&c.SchoolID, &c.ParentUserID, &c.ParentName, &c.ParentNameEn,
			&c.PreferredLocale, &c.IsDemo, &c.StudentUserID,
		); scanErr != nil {
			continue
		}
		out = append(out, c)
	}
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
// idempotently generates weekly growth reports with AI quota awareness and deterministic fallback.
type WeeklyReportSchedulerService struct {
	store         weeklyReportStore
	generator     weeklyReportGenerator
	quotaChecker  WeeklyReportQuotaChecker
	errorRecorder observability.ErrorRecorder
	batchLimit    int
	now           func() time.Time
	bgWg          sync.WaitGroup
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
		store:      store,
		generator:  gen,
		batchLimit: defaultWeeklyReportBatchLimit,
		now:        func() time.Time { return time.Now().UTC() },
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
// each missing report once (idempotent), falling back to deterministic rule-based summary if
// AI quota is exceeded or external AI providers fail.
func (s *WeeklyReportSchedulerService) RunOnce(ctx context.Context, now time.Time) (WeeklyReportRunSummary, error) {
	weekStart, weekEnd := ComputeWeeklyReportWindow(now)
	summary := WeeklyReportRunSummary{
		WeekStart: weekStart,
		WeekEnd:   weekEnd,
	}
	if s == nil || s.store == nil || s.generator == nil {
		return summary, nil
	}

	candidates, err := s.store.ListMissingWeeklyReportCandidates(ctx, weekStart, weekEnd, s.batchLimit)
	if err != nil {
		return summary, err
	}
	summary.Scanned = len(candidates)

	for _, cand := range candidates {
		if ctx.Err() != nil {
			break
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
			if qErr := s.quotaChecker(ctx, parent, "parent.weekly_report.scheduled"); qErr != nil {
				forceDeterministic = true
			}
		}

		genCtx := ai.WithCallMeta(ctx, ai.CallMeta{
			SchoolID: cand.SchoolID,
			UserID:   cand.ParentUserID,
			Role:     "parent",
			Endpoint: "parent.weekly_report.scheduled",
			IsDemo:   cand.IsDemo,
		})
		if forceDeterministic {
			genCtx = ai.WithForceMock(genCtx)
		}

		in := GenerateWeeklyReportInput{
			RequestProviderConfig: ai.RequestProviderConfig{Locale: locale},
			WeekStart:             weekStart,
			WeekEnd:               weekEnd,
			Timezone:              "Asia/Shanghai",
		}

		report, genErr := s.generator.GenerateParentWeeklyReport(genCtx, parent, cand.StudentUserID, in)
		if genErr != nil && !forceDeterministic && ctx.Err() == nil {
			// External AI unavailable: automatically degrade to deterministic rule-based summary.
			forceDeterministic = true
			report, genErr = s.generator.GenerateParentWeeklyReport(ai.WithForceMock(genCtx), parent, cand.StudentUserID, in)
		}
		if genErr != nil {
			summary.SkippedOrFailed++
			slog.WarnContext(ctx, "weekly_report_scheduler_item_failed",
				slog.String("school_id", cand.SchoolID),
				slog.String("parent_id", cand.ParentUserID),
				slog.String("student_id", cand.StudentUserID),
				slog.String("error", genErr.Error()),
			)
			continue
		}

		summary.Generated++
		if forceDeterministic || report.UsedFallback {
			summary.FallbackUsed++
		}
		s.store.DispatchWeeklyReportReadyNotification(ctx, cand, report)
	}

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
				runCtx, cancel := context.WithTimeout(ctx, defaultWeeklyReportRunBudget)
				if res, err := s.RunOnce(runCtx, s.now()); err != nil && ctx.Err() == nil {
					slog.WarnContext(ctx, "weekly_report_scheduler_tick_failed", slog.String("error", err.Error()))
				} else if res.Generated > 0 {
					slog.InfoContext(ctx, "weekly_report_scheduler_tick_completed",
						slog.String("week_start", res.WeekStart),
						slog.String("week_end", res.WeekEnd),
						slog.Int("generated", res.Generated),
						slog.Int("fallback_used", res.FallbackUsed),
					)
				}
				cancel()
			}
		}
	})
}

// Shutdown waits for the background weekly report loop to exit cleanly.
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
