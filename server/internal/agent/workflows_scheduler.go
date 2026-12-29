package agent

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

const (
	DefaultWorkflowScanInterval    = 30 * time.Second
	defaultWorkflowScanBatch       = 20
	defaultWorkflowSlotWakeupDelay = 500 * time.Millisecond
)

type workflowProcessOutcome uint8

const (
	workflowProcessSkipped workflowProcessOutcome = iota
	workflowProcessDispatched
	workflowProcessDeferredPoolFull
	workflowProcessDeferredUserFull
)

// workflowSchedulerScanHook allows unit tests to override per-tick scan execution
// (e.g. to inject a panic) without mutating RuntimeService fields in runtime.go.
var workflowSchedulerScanHook atomic.Pointer[func(ctx context.Context, s *RuntimeService, now time.Time)]

// WorkflowQuotaChecker checks whether a background scheduled workflow run is allowed
// under the school's daily platform AI token quota policy.
type WorkflowQuotaChecker func(ctx context.Context, schoolID, role string) error

// WorkflowAdmissionController enforces unified background admission (RPM, concurrency,
// and daily platform token quota with in-flight reservation), applies demo isolation,
// and returns a release callback plus forceMock flag.
type WorkflowAdmissionController func(ctx context.Context, schoolID, userID, role string, isDemo bool) (func(), bool, error)

// SetWorkflowQuotaChecker attaches a school AI quota checker for scheduled background workflows.
func (s *RuntimeService) SetWorkflowQuotaChecker(checker WorkflowQuotaChecker) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.workflowQuotaChecker = checker
	s.mu.Unlock()
}

func (s *RuntimeService) getWorkflowQuotaChecker() WorkflowQuotaChecker {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	c := s.workflowQuotaChecker
	s.mu.Unlock()
	return c
}

// SetWorkflowAdmissionController attaches a unified background admission & reservation controller
// (such as AIGovernor.AcquireBackgroundAdmission) for scheduled workflows.
func (s *RuntimeService) SetWorkflowAdmissionController(ctrl WorkflowAdmissionController) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.workflowAdmissionController = ctrl
	s.mu.Unlock()
}

func (s *RuntimeService) getWorkflowAdmissionController() WorkflowAdmissionController {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	c := s.workflowAdmissionController
	s.mu.Unlock()
	return c
}

// StartWorkflowSchedulerLoop starts a Go-native background scanning loop on RuntimeService
// that periodically claims due scheduled workflows and dispatches them via ScheduleRunWithSlot.
// It stops gracefully when either ctx is cancelled or RuntimeService.Shutdown is invoked.
func (s *RuntimeService) StartWorkflowSchedulerLoop(ctx context.Context, interval time.Duration) {
	if s == nil {
		return
	}
	if interval <= 0 {
		interval = DefaultWorkflowScanInterval
	}
	s.mu.Lock()
	if s.workflowSchedulerRunning {
		s.mu.Unlock()
		return
	}
	s.workflowSchedulerRunning = true
	s.mu.Unlock()

	if ctx == nil {
		ctx = context.Background()
	}
	baseCtx := s.baseCtx
	if baseCtx == nil {
		baseCtx = context.Background()
	}

	s.wg.Add(1)
	observability.SafeGo(baseCtx, "agent_workflow_scheduler", observability.ErrorRecorderFunc(func(recCtx context.Context, rec observability.ServerErrorRecord) {
		if r := observability.DefaultErrorRecorder(); r != nil {
			r.RecordBackendError(recCtx, rec)
		}
	}), func() {
		defer s.wg.Done()
		defer func() {
			s.mu.Lock()
			s.workflowSchedulerRunning = false
			s.mu.Unlock()
		}()

		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		slotFreedCh := s.getWorkflowSlotFreedCh()
		var wakeupTimer *time.Timer
		var wakeupCh <-chan time.Time
		defer func() {
			if wakeupTimer != nil {
				wakeupTimer.Stop()
			}
		}()

		// 启动时幂等补齐存量已绑定家庭的默认每周五 19:00-19:59 错峰成长周报计划（不覆盖已有配置）。
		if s.services != nil && s.services.AuthRepo != nil {
			bfCtx, bfCancel := context.WithTimeout(baseCtx, 15*time.Second)
			if createdCount, bfErr := s.services.AuthRepo.EnsureDefaultParentWeeklyWorkflowsBackfill(bfCtx, time.Now().UTC()); bfErr != nil {
				slog.WarnContext(bfCtx, "parent_weekly_workflow_backfill_failed", slog.String("error", bfErr.Error()))
			} else if createdCount > 0 {
				slog.InfoContext(bfCtx, "parent_weekly_workflow_backfill_completed", slog.Int64("created", createdCount))
			}
			bfCancel()
		}

		for {
			select {
			case <-ctx.Done():
				return
			case <-baseCtx.Done():
				return
			case now := <-ticker.C:
				if wakeupTimer != nil {
					if !wakeupTimer.Stop() {
						select {
						case <-wakeupTimer.C:
						default:
						}
					}
					wakeupCh = nil
				}
				s.runScheduledWorkflowScan(baseCtx, now.UTC())
			case <-slotFreedCh:
				if wakeupCh == nil && s.workflowHasBacklog.Load() {
					delay := s.getWorkflowSlotWakeupDelay()
					if wakeupTimer == nil {
						wakeupTimer = time.NewTimer(delay)
					} else {
						wakeupTimer.Reset(delay)
					}
					wakeupCh = wakeupTimer.C
				}
			case now := <-wakeupCh:
				wakeupCh = nil
				s.runScheduledWorkflowScan(baseCtx, now.UTC())
			}
		}
	})
}

func (s *RuntimeService) runScheduledWorkflowScan(baseCtx context.Context, now time.Time) {
	scanCtx, cancel := context.WithTimeout(baseCtx, 25*time.Second)
	defer cancel()
	defer func() {
		if r := recover(); r != nil {
			observability.RecordRecoveredPanic(scanCtx, "agent_workflow_scheduler", observability.DefaultErrorRecorder(), r)
		}
	}()

	if hook := workflowSchedulerScanHook.Load(); hook != nil && *hook != nil {
		(*hook)(scanCtx, s, now)
		return
	}
	s.ProcessDueWorkflows(scanCtx, now)
}

// ProcessDueWorkflows scans enabled workflows whose next_run_at <= now, reserves a dedicated
// background concurrency slot before atomically claiming each cycle via UNIQUE(workflow_id, scheduled_for),
// enforces school AI quota and permissions, and dispatches eligible runs through ScheduleRunWithSlot.
// Returns the number of workflow runs successfully dispatched.
func (s *RuntimeService) ProcessDueWorkflows(ctx context.Context, now time.Time) int {
	if s == nil || s.repo == nil || s.repo.pool == nil {
		return 0
	}
	availableSlots := s.AvailableBackgroundWorkflowSlots()
	if availableSlots <= 0 {
		s.workflowHasBacklog.Store(true)
		if s.AvailableBackgroundWorkflowSlots() > 0 {
			s.notifyWorkflowSlotFreed()
		}
		return 0
	}
	scanLimit := min(defaultWorkflowScanBatch, availableSlots*2)
	due, err := s.repo.listDueWorkflows(ctx, now, scanLimit)
	if err != nil {
		slog.WarnContext(ctx, "agent_workflow_scan_failed", slog.String("error", err.Error()))
		return 0
	}
	dispatched := 0
	hasBacklog := len(due) >= scanLimit
	poolSaturated := false
	for _, wf := range due {
		if ctx.Err() != nil {
			hasBacklog = true
			break
		}
		outcome := s.processSingleDueWorkflow(ctx, wf, now)
		switch outcome {
		case workflowProcessDispatched:
			dispatched++
		case workflowProcessDeferredPoolFull:
			hasBacklog = true
			poolSaturated = true
		case workflowProcessDeferredUserFull:
			hasBacklog = true
		}
		if outcome == workflowProcessDeferredPoolFull {
			break
		}
	}
	s.workflowHasBacklog.Store(hasBacklog)
	if (poolSaturated || (len(due) >= scanLimit && dispatched > 0)) && s.AvailableBackgroundWorkflowSlots() > 0 {
		s.notifyWorkflowSlotFreed()
	}
	return dispatched
}

func (s *RuntimeService) processSingleDueWorkflow(ctx context.Context, wf workflowRow, now time.Time) workflowProcessOutcome {
	if wf.NextRunAt == nil {
		return workflowProcessSkipped
	}
	scheduledFor := wf.NextRunAt.UTC()

	_, sched, err := NormalizeCronExpr(wf.CronExpr)
	if err != nil {
		slog.WarnContext(ctx, "agent_workflow_invalid_cron",
			slog.String("workflow_id", wf.ID),
			slog.String("cron_expr", wf.CronExpr),
			slog.String("error", err.Error()),
		)
		return workflowProcessSkipped
	}
	_, loc, err := ResolveWorkflowLocation(wf.Timezone)
	if err != nil {
		loc = time.UTC
	}
	nextRunAt, err := sched.Next(now, loc)
	if err != nil {
		slog.WarnContext(ctx, "agent_workflow_next_run_failed",
			slog.String("workflow_id", wf.ID),
			slog.String("error", err.Error()),
		)
		return workflowProcessSkipped
	}
	// Preserve legacy high-frequency workflows without silent deletion, but throttle
	// their next scheduled trigger to at least minWorkflowInterval from now.
	_, _, minInterval := s.getWorkflowLimits()
	if minInterval > 0 {
		if minErr := sched.ValidateMinInterval(minInterval, now, loc); minErr != nil {
			slog.WarnContext(ctx, "agent_workflow_legacy_high_frequency_throttled",
				slog.String("workflow_id", wf.ID),
				slog.String("school_id", wf.SchoolID),
				slog.String("cron_expr", wf.CronExpr),
				slog.String("min_interval", minInterval.String()),
			)
			minNext := now.UTC().Add(minInterval)
			if nextRunAt.Before(minNext) {
				if throttled, tErr := sched.Next(minNext.Add(-time.Minute), loc); tErr == nil {
					nextRunAt = throttled
				} else {
					nextRunAt = minNext
				}
			}
		}
	}

	// Reserve dedicated background workflow concurrency slot BEFORE claiming or advancing next_run_at
	// so transient slot saturation never drops scheduled cycles or emits skipped_concurrency alerts.
	releaseBgSlot, slotErr := s.TryReserveBackgroundWorkflowSlot(wf.UserID)
	if slotErr != nil {
		_, errCode, _ := ExtractErrorInfo(slotErr)
		if errCode == "AGENT_USER_CONCURRENCY_LIMITED" {
			return workflowProcessDeferredUserFull
		}
		return workflowProcessDeferredPoolFull
	}

	var releaseGovSlot func()
	handedOff := false
	defer func() {
		if !handedOff {
			if releaseGovSlot != nil {
				releaseGovSlot()
			}
			if releaseBgSlot != nil {
				releaseBgSlot()
			}
		}
	}()

	wfRunID := "agwfr_" + ai.RandomHex(6)
	claimed, err := s.repo.claimScheduledWorkflowRun(ctx, wf, wfRunID, scheduledFor, nextRunAt, now)
	if err != nil {
		slog.WarnContext(ctx, "agent_workflow_claim_failed",
			slog.String("workflow_id", wf.ID),
			slog.String("error", err.Error()),
		)
		return workflowProcessSkipped
	}
	if !claimed {
		// Another server instance already claimed (workflow_id, scheduled_for).
		return workflowProcessSkipped
	}

	// Load and validate active workflow owner user (users.status = 'active').
	owner, err := s.repo.loadWorkflowOwnerUser(ctx, wf.UserID, wf.SchoolID)
	if err != nil {
		code := "WORKFLOW_OWNER_LOOKUP_FAILED"
		msg := fmt.Sprintf("查询计划创建人状态失败，本次定时任务已跳过：%v", err)
		s.handleScheduledTransientFailure(ctx, wf, wfRunID, code, msg, now)
		return workflowProcessSkipped
	}
	if owner == nil {
		code := "WORKFLOW_OWNER_INACTIVE"
		msg := "计划创建人账号不存在、已停用或已移出学校，定时工作流已自动停用。"
		s.disableClaimedWorkflowRun(ctx, wf, wfRunID, code, msg, now, false)
		return workflowProcessSkipped
	}
	if owner.Role != wf.Role && owner.Role != "admin" {
		code := "WORKFLOW_ROLE_CHANGED"
		msg := "账号角色已变更，定时工作流已自动停用，请重新检查并配置。"
		s.disableClaimedWorkflowRun(ctx, wf, wfRunID, code, msg, now, true)
		return workflowProcessSkipped
	}

	// Re-verify parent-child binding on every scheduled execution to prevent unauthorized data access.
	if wf.Role == "parent" {
		if _, err := s.verifyParentChildAccess(ctx, owner, wf.StudentID); err != nil {
			statusCode, _, _ := ExtractErrorInfo(err)
			if statusCode >= http.StatusBadRequest && statusCode < http.StatusInternalServerError {
				code := "PARENT_STUDENT_UNLINKED"
				msg := "家长与孩子绑定关系已变更，定时成长简报已自动停用。"
				s.disableClaimedWorkflowRun(ctx, wf, wfRunID, code, msg, now, true)
			} else {
				code := "PARENT_VERIFY_FAILED"
				msg := fmt.Sprintf("复核亲子绑定关系失败：%v", err)
				s.handleScheduledTransientFailure(ctx, wf, wfRunID, code, msg, now)
			}
			return workflowProcessSkipped
		}
	}

	// Re-verify student self-only scope and exam AI lock before scheduled execution.
	if wf.Role == "student" || owner.Role == "student" {
		if (wf.ClassID != nil && strings.TrimSpace(*wf.ClassID) != "") ||
			(wf.StudentID != nil && strings.TrimSpace(*wf.StudentID) != "" && strings.TrimSpace(*wf.StudentID) != owner.ID) {
			code := "WORKFLOW_SCOPE_INVALID"
			msg := "学生定时学习提醒仅限本人数据范围，该计划已自动停用。"
			s.disableClaimedWorkflowRun(ctx, wf, wfRunID, code, msg, now, true)
			return workflowProcessSkipped
		}
		if lockErr := s.CheckExamAILock(ctx, owner); lockErr != nil {
			_, errCode, errMsg := ExtractErrorInfo(lockErr)
			if errCode == "" {
				errCode = service.ErrCodeExamInProgressAILocked
			}
			if errMsg == "" {
				errMsg = "限时测验进行中，本次定时学习提醒已跳过。"
			}
			s.failClaimedWorkflowRun(ctx, wf, wfRunID, "failed", errCode, errMsg, now, false)
			return workflowProcessSkipped
		}
	}

	// Re-verify teacher/admin class permissions and archived status before every scheduled execution.
	if wf.ClassID != nil && strings.TrimSpace(*wf.ClassID) != "" {
		classID := strings.TrimSpace(*wf.ClassID)
		exists, archived, classErr := s.repo.checkWorkflowClassStatus(ctx, owner.SchoolID, classID)
		if classErr != nil {
			code := "WORKFLOW_CLASS_CHECK_FAILED"
			msg := fmt.Sprintf("复核目标班级状态失败：%v", classErr)
			s.handleScheduledTransientFailure(ctx, wf, wfRunID, code, msg, now)
			return workflowProcessSkipped
		}
		if !exists {
			code := "WORKFLOW_CLASS_NOT_FOUND"
			msg := "目标班级不存在或已删除，定时工作流已自动停用。"
			s.disableClaimedWorkflowRun(ctx, wf, wfRunID, code, msg, now, true)
			return workflowProcessSkipped
		}
		if archived {
			code := "WORKFLOW_CLASS_ARCHIVED"
			msg := "目标班级已归档，定时工作流已自动停用。"
			s.disableClaimedWorkflowRun(ctx, wf, wfRunID, code, msg, now, true)
			return workflowProcessSkipped
		}
		// 仅允许持久化班级归属教师与管理员继续调度跨日班级定时工作流，临时当日代课教师将被自动停用。
		allowed, permErr := repository.NewClassAccessScope(s.repo.pool).CanTeacherReadClass(ctx, owner, classID, false)
		if permErr != nil {
			code := "WORKFLOW_CLASS_PERM_CHECK_FAILED"
			msg := fmt.Sprintf("复核班级访问权限失败：%v", permErr)
			s.handleScheduledTransientFailure(ctx, wf, wfRunID, code, msg, now)
			return workflowProcessSkipped
		}
		if !allowed {
			code := "WORKFLOW_CLASS_FORBIDDEN"
			msg := "您已不再拥有该班级的访问权限，定时工作流已自动停用。"
			s.disableClaimedWorkflowRun(ctx, wf, wfRunID, code, msg, now, true)
			return workflowProcessSkipped
		}
	}

	// Unified background admission & reservation (school/user RPM, concurrency, daily token quota + in-flight estimate).
	forceMock := false
	if admission := s.getWorkflowAdmissionController(); admission != nil {
		rel, admForceMock, admErr := admission(ctx, owner.SchoolID, owner.ID, owner.Role, owner.IsDemo)
		if admErr != nil {
			_, errCode, errMsg := ExtractErrorInfo(admErr)
			runStatus := "skipped_quota"
			if errCode == "AI_CONCURRENCY_LIMITED" || errCode == "AI_SCHOOL_CONCURRENCY_LIMITED" {
				runStatus = "skipped_concurrency"
			}
			if errCode == "" {
				errCode = "AI_DAILY_QUOTA_EXCEEDED"
			}
			if errMsg == "" {
				errMsg = "学校 AI 配额、并发或速率预算受限，本次定时工作流已顺延至下一周期。"
			}
			s.failClaimedWorkflowRun(ctx, wf, wfRunID, runStatus, errCode, errMsg, now, true)
			return workflowProcessSkipped
		}
		releaseGovSlot = rel
		forceMock = admForceMock
	} else if quotaChecker := s.getWorkflowQuotaChecker(); quotaChecker != nil {
		if qErr := quotaChecker(ctx, owner.SchoolID, owner.Role); qErr != nil {
			_, errCode, errMsg := ExtractErrorInfo(qErr)
			if errCode == "" {
				errCode = "AI_DAILY_QUOTA_EXCEEDED"
			}
			if errMsg == "" {
				errMsg = "学校今日 AI 配额已用尽，本次定时工作流已顺延至下一周期。"
			}
			s.failClaimedWorkflowRun(ctx, wf, wfRunID, "skipped_quota", errCode, errMsg, now, true)
			return workflowProcessSkipped
		}
	}

	combinedRelease := onceCombineReleases(releaseBgSlot, releaseGovSlot)
	wfItem := mapWorkflowRow(wf)

	// 家长每周成长周报工作流在 AISvc 可用时直接调用 GenerateParentWeeklyReport 幂等持久化写入 parent_weekly_reports 并发送温和送达通知。
	if wfItem.TemplateType == TemplateParentWeeklyGrowthBrief &&
		s.services != nil && s.services.AISvc != nil &&
		wfItem.StudentID != nil && strings.TrimSpace(*wfItem.StudentID) != "" {
		studentID := strings.TrimSpace(*wfItem.StudentID)
		_ = s.repo.updateWorkflowRunRecord(ctx, wfRunID, "running", nil, nil, nil, nil)
		_ = s.repo.updateWorkflowLastRun(ctx, wf.ID, now, "running", nil, nil, nil)
		handedOff = true
		s.scheduleParentWeeklyReportWorkflow(wf, wfRunID, owner, studentID, forceMock, combinedRelease)
		return workflowProcessDispatched
	}

	execOpts := buildScheduledWorkflowRunOptions(wfItem, forceMock)
	createCtx := ctx
	if forceMock {
		createCtx = ai.WithForceMock(createCtx)
	}
	created, err := s.createRunForWorkflow(createCtx, owner, wfItem, execOpts)
	if err != nil {
		_, errCode, errMsg := ExtractErrorInfo(err)
		if errCode == "" {
			errCode = "WORKFLOW_CREATE_RUN_FAILED"
		}
		if errMsg == "" {
			errMsg = fmt.Sprintf("创建定时任务失败：%v", err)
		}
		s.handleScheduledTransientFailure(ctx, wf, wfRunID, errCode, errMsg, now)
		return workflowProcessSkipped
	}

	_ = s.repo.updateWorkflowRunRecord(ctx, wfRunID, "queued", &created.Session.ID, &created.Run.ID, nil, nil)
	_ = s.repo.updateWorkflowLastRun(ctx, wf.ID, now, "queued", &created.Run.ID, &created.Session.ID, nil)

	handedOff = true
	s.ScheduleRunWithSlot(created.Run.ID, owner, execOpts, combinedRelease)
	return workflowProcessDispatched
}

// buildScheduledWorkflowRunOptions 构造无人值守定时工作流的执行选项：
// 对所有角色（教师、家长、学生、管理员）统一强制启用 ReadOnlyToolsOnly=true，
// 避免后台无人值守任务误调写工具进入 awaiting_confirmation 挂起超时；
// 不影响人工手动触发工作流与交互式对话的写工具确认流程。
func buildScheduledWorkflowRunOptions(wfItem WorkflowItem, forceMock bool) RunExecutionOptions {
	return RunExecutionOptions{
		AllowFallback:     true,
		ReadOnlyToolsOnly: true,
		AgentContext:      buildWorkflowAgentContext(wfItem),
		ForceMock:         forceMock,
		Endpoint:          AgentRunEndpointWorkflowScheduled,
	}
}

func (s *RuntimeService) scheduleParentWeeklyReportWorkflow(
	wf workflowRow,
	wfRunID string,
	owner *auth.AuthUser,
	studentID string,
	forceMock bool,
	release func(),
) {
	baseCtx := s.baseCtx
	if baseCtx == nil {
		baseCtx = context.Background()
	}
	s.wg.Add(1)
	observability.SafeGo(baseCtx, "agent_parent_weekly_report_workflow", observability.ErrorRecorderFunc(func(recCtx context.Context, rec observability.ServerErrorRecord) {
		if r := observability.DefaultErrorRecorder(); r != nil {
			r.RecordBackendError(recCtx, rec)
		}
	}), func() {
		defer s.wg.Done()
		if release != nil {
			defer release()
		}
		runCtx, cancel := context.WithTimeout(baseCtx, 90*time.Second)
		defer cancel()
		if owner != nil {
			runCtx = ai.WithCallMeta(runCtx, ai.CallMeta{
				SchoolID: owner.SchoolID,
				UserID:   owner.ID,
				Role:     owner.Role,
				Endpoint: AgentRunEndpointWorkflowScheduled,
				IsDemo:   owner.IsDemo,
			})
		}
		if forceMock {
			runCtx = ai.WithForceMock(runCtx)
		}

		report, err := s.executeParentWeeklyReportPersistence(runCtx, owner, studentID, wf.Timezone)
		completedAt := time.Now().UTC()
		if err != nil {
			_, errCode, errMsg := ExtractErrorInfo(err)
			if errCode == "" {
				errCode = "WEEKLY_REPORT_GENERATION_FAILED"
			}
			if errMsg == "" {
				errMsg = fmt.Sprintf("自动生成成长周报失败：%v", err)
			}
			errCtx, errCancel := context.WithTimeout(context.WithoutCancel(baseCtx), 5*time.Second)
			defer errCancel()
			s.handleScheduledTransientFailure(errCtx, wf, wfRunID, errCode, errMsg, completedAt)
			return
		}

		updateCtx, updateCancel := context.WithTimeout(context.WithoutCancel(baseCtx), 5*time.Second)
		defer updateCancel()
		_ = s.repo.updateWorkflowRunRecord(updateCtx, wfRunID, "completed", nil, nil, nil, nil)
		_ = s.repo.updateWorkflowLastRun(updateCtx, wf.ID, completedAt, "completed", nil, nil, nil)
		s.dispatchParentWeeklyReportReadyNotification(updateCtx, owner, studentID, report)
	})
}

func (s *RuntimeService) executeParentWeeklyReportPersistence(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID string,
	timezone string,
) (repository.ParentWeeklyReportItem, error) {
	locale := "zh-CN"
	if parent != nil && strings.EqualFold(strings.TrimSpace(parent.PreferredLocale), "en") {
		locale = "en"
	}
	return s.services.AISvc.GenerateParentWeeklyReport(ctx, parent, studentID, service.GenerateWeeklyReportInput{
		RequestProviderConfig: ai.RequestProviderConfig{
			Locale: locale,
		},
		Timezone: strings.TrimSpace(timezone),
	})
}

func (s *RuntimeService) dispatchParentWeeklyReportReadyNotification(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID string,
	report repository.ParentWeeklyReportItem,
) {
	if s == nil || s.repo == nil || s.repo.pool == nil || parent == nil {
		return
	}
	sid := strings.TrimSpace(studentID)
	var childPtr *string
	if sid != "" {
		childPtr = &sid
	}
	var entityPtr *string
	if strings.TrimSpace(report.ID) != "" {
		rid := strings.TrimSpace(report.ID)
		entityPtr = &rid
	}
	period := strings.TrimSpace(report.WeekStart)
	if end := strings.TrimSpace(report.WeekEnd); end != "" && end != period {
		period = fmt.Sprintf("%s ~ %s", period, end)
	}
	bodyZh := "本周成长周报已自动为您印制完成，包含孩子本周出勤、作业进展、亮点记录与家庭陪伴小建议，点击即可查看。"
	bodyEn := "This week's growth report is ready with attendance, assignment progress, highlights, and gentle home tips. Tap to view."
	if period != "" {
		bodyZh = fmt.Sprintf("统计周期 %s 的成长周报已自动为您印制完成，包含本周亮点记录与家庭陪伴小建议，点击即可查看。", period)
		bodyEn = fmt.Sprintf("Your child's growth report for %s is ready with weekly highlights and gentle home tips. Tap to view.", period)
	}
	repository.DispatchNotifications(ctx, s.repo.pool, []repository.NotificationInput{{
		SchoolID:       parent.SchoolID,
		UserID:         parent.ID,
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

func onceCombineReleases(fns ...func()) func() {
	var once sync.Once
	return func() {
		once.Do(func() {
			for _, fn := range fns {
				if fn != nil {
					fn()
				}
			}
		})
	}
}

func (s *RuntimeService) disableClaimedWorkflowRun(
	ctx context.Context,
	wf workflowRow,
	wfRunID, errCode, errMsg string,
	now time.Time,
	notify bool,
) {
	codePtr := strPtr(errCode)
	msgPtr := strPtr(errMsg)
	_ = s.repo.updateWorkflowRunRecord(ctx, wfRunID, "failed", nil, nil, codePtr, msgPtr)
	_ = s.repo.updateWorkflowLastRun(ctx, wf.ID, now, "failed", nil, nil, msgPtr)
	disabledNow, err := s.repo.disableWorkflowWithReason(ctx, wf.ID, errMsg, now)
	if err != nil {
		slog.WarnContext(ctx, "agent_workflow_auto_disable_failed",
			slog.String("workflow_id", wf.ID),
			slog.String("error_code", errCode),
			slog.String("error", err.Error()),
		)
	}
	if notify && disabledNow && s.repo != nil && s.repo.pool != nil {
		title := fmt.Sprintf("定时计划「%s」已自动停用", strings.TrimSpace(wf.Name))
		_ = s.repo.dispatchAgentNotificationWith(
			ctx, s.repo.pool, wf.SchoolID, wf.UserID, wf.Role, wf.StudentID,
			"warning", title, errMsg, wf.ID,
		)
	}
}

func (s *RuntimeService) handleScheduledTransientFailure(
	ctx context.Context,
	wf workflowRow,
	wfRunID, errCode, errMsg string,
	now time.Time,
) {
	codePtr := strPtr(errCode)
	msgPtr := strPtr(errMsg)
	_ = s.repo.updateWorkflowRunRecord(ctx, wfRunID, "failed", nil, nil, codePtr, msgPtr)
	_ = s.repo.updateWorkflowLastRun(ctx, wf.ID, now, "failed", nil, nil, msgPtr)

	threshold := s.getWorkflowCircuitBreakerThreshold()
	reason := fmt.Sprintf("连续失败 %d 次已自动停用：%s", threshold, textutil.TruncateRunes(strings.TrimSpace(errMsg), 200))
	disabledNow, _, err := s.repo.recordWorkflowFailureAndMaybeDisable(ctx, wf.ID, threshold, reason, now)
	if err != nil {
		slog.WarnContext(ctx, "agent_workflow_circuit_breaker_update_failed",
			slog.String("workflow_id", wf.ID),
			slog.String("error", err.Error()),
		)
		return
	}
	if disabledNow && s.repo != nil && s.repo.pool != nil {
		title := fmt.Sprintf("定时计划「%s」连续失败已自动停用", strings.TrimSpace(wf.Name))
		_ = s.repo.dispatchAgentNotificationWith(
			ctx, s.repo.pool, wf.SchoolID, wf.UserID, wf.Role, wf.StudentID,
			"warning", title, reason, wf.ID,
		)
	}
}

func (s *RuntimeService) failClaimedWorkflowRun(
	ctx context.Context,
	wf workflowRow,
	wfRunID, status, errCode, errMsg string,
	now time.Time,
	notify bool,
) {
	codePtr := strPtr(errCode)
	msgPtr := strPtr(errMsg)
	_ = s.repo.updateWorkflowRunRecord(ctx, wfRunID, status, nil, nil, codePtr, msgPtr)
	_ = s.repo.updateWorkflowLastRun(ctx, wf.ID, now, status, nil, nil, msgPtr)

	if notify && s.repo != nil && s.repo.pool != nil {
		title := fmt.Sprintf("定时计划「%s」本次未执行", strings.TrimSpace(wf.Name))
		_ = s.repo.dispatchAgentNotificationWith(
			ctx, s.repo.pool, wf.SchoolID, wf.UserID, wf.Role, wf.StudentID,
			"warning", title, errMsg, wf.ID,
		)
	}
}

func (s *RuntimeService) syncWorkflowRunStatus(ctx context.Context, runID, status string, errMsg *string) {
	if s == nil || s.repo == nil || s.repo.pool == nil || strings.TrimSpace(runID) == "" {
		return
	}
	syncCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	notice, err := s.repo.syncWorkflowStatusByAgentRun(syncCtx, runID, status, errMsg, s.getWorkflowCircuitBreakerThreshold())
	if err != nil {
		slog.WarnContext(syncCtx, "agent_workflow_status_sync_failed",
			slog.String("run_id", runID),
			slog.String("status", status),
			slog.String("error", err.Error()),
		)
		return
	}
	if notice != nil {
		title := fmt.Sprintf("定时计划「%s」连续失败已自动停用", strings.TrimSpace(notice.Workflow.Name))
		_ = s.repo.dispatchAgentNotificationWith(
			syncCtx, s.repo.pool,
			notice.Workflow.SchoolID, notice.Workflow.UserID, notice.Workflow.Role, notice.Workflow.StudentID,
			"warning", title, notice.Reason, notice.Workflow.ID,
		)
	}
}
