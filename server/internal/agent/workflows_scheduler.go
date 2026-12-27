package agent

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
)

const (
	DefaultWorkflowScanInterval = 30 * time.Second
	defaultWorkflowScanBatch    = 20
)

// WorkflowQuotaChecker checks whether a background scheduled workflow run is allowed
// under the school's daily platform AI token quota policy.
type WorkflowQuotaChecker func(ctx context.Context, schoolID, role string) error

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

	baseCtx := s.baseCtx
	if baseCtx == nil {
		baseCtx = context.Background()
	}

	s.wg.Go(func() {
		defer func() {
			s.mu.Lock()
			s.workflowSchedulerRunning = false
			s.mu.Unlock()
		}()

		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-baseCtx.Done():
				return
			case now := <-ticker.C:
				scanCtx, cancel := context.WithTimeout(baseCtx, 25*time.Second)
				s.ProcessDueWorkflows(scanCtx, now.UTC())
				cancel()
			}
		}
	})
}

// ProcessDueWorkflows scans enabled workflows whose next_run_at <= now, atomically claims each
// cycle via UNIQUE(workflow_id, scheduled_for), enforces school AI quota and concurrency slots,
// and dispatches eligible runs through ScheduleRunWithSlot.
// Returns the number of workflow runs successfully dispatched.
func (s *RuntimeService) ProcessDueWorkflows(ctx context.Context, now time.Time) int {
	if s == nil || s.repo == nil || s.repo.pool == nil {
		return 0
	}
	due, err := s.repo.listDueWorkflows(ctx, now, defaultWorkflowScanBatch)
	if err != nil {
		slog.WarnContext(ctx, "agent_workflow_scan_failed", slog.String("error", err.Error()))
		return 0
	}
	dispatched := 0
	for _, wf := range due {
		if ctx.Err() != nil {
			break
		}
		if s.processSingleDueWorkflow(ctx, wf, now) {
			dispatched++
		}
	}
	return dispatched
}

func (s *RuntimeService) processSingleDueWorkflow(ctx context.Context, wf workflowRow, now time.Time) bool {
	if wf.NextRunAt == nil {
		return false
	}
	scheduledFor := wf.NextRunAt.UTC()

	_, sched, err := NormalizeCronExpr(wf.CronExpr)
	if err != nil {
		slog.WarnContext(ctx, "agent_workflow_invalid_cron",
			slog.String("workflow_id", wf.ID),
			slog.String("cron_expr", wf.CronExpr),
			slog.String("error", err.Error()),
		)
		return false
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
		return false
	}

	wfRunID := "agwfr_" + ai.RandomHex(6)
	claimed, err := s.repo.claimScheduledWorkflowRun(ctx, wf, wfRunID, scheduledFor, nextRunAt, now)
	if err != nil {
		slog.WarnContext(ctx, "agent_workflow_claim_failed",
			slog.String("workflow_id", wf.ID),
			slog.String("error", err.Error()),
		)
		return false
	}
	if !claimed {
		// Another server instance already claimed (workflow_id, scheduled_for).
		return false
	}

	// Load and validate workflow owner user.
	owner, err := s.repo.loadWorkflowOwnerUser(ctx, wf.UserID, wf.SchoolID)
	if err != nil || owner == nil {
		code := "WORKFLOW_OWNER_NOT_FOUND"
		msg := "计划创建人账号不存在或已移出学校，本次定时任务已跳过。"
		s.failClaimedWorkflowRun(ctx, wf, wfRunID, "failed", code, msg, now, false)
		return false
	}
	if owner.Role != wf.Role && owner.Role != "admin" {
		code := "FORBIDDEN"
		msg := "账号角色已变更，本次定时任务已跳过。"
		s.failClaimedWorkflowRun(ctx, wf, wfRunID, "failed", code, msg, now, true)
		return false
	}

	// Re-verify parent-child binding on every scheduled execution to prevent unauthorized data access.
	if wf.Role == "parent" {
		if _, err := s.verifyParentChildAccess(ctx, owner, wf.StudentID); err != nil {
			code := "PARENT_STUDENT_UNLINKED"
			msg := "家长与孩子绑定关系已变更，本次定时成长简报已跳过。"
			s.failClaimedWorkflowRun(ctx, wf, wfRunID, "failed", code, msg, now, true)
			return false
		}
	}

	// Check school-level daily AI quota before spawning a background run.
	if quotaChecker := s.getWorkflowQuotaChecker(); quotaChecker != nil {
		if qErr := quotaChecker(ctx, owner.SchoolID, owner.Role); qErr != nil {
			_, errCode, errMsg := ExtractErrorInfo(qErr)
			if errCode == "" {
				errCode = "AI_DAILY_QUOTA_EXCEEDED"
			}
			if errMsg == "" {
				errMsg = "学校今日 AI 配额已用尽，本次定时工作流已顺延至下一周期。"
			}
			s.failClaimedWorkflowRun(ctx, wf, wfRunID, "skipped_quota", errCode, errMsg, now, true)
			return false
		}
	}

	// Reserve global & per-user concurrency slot so scheduled jobs never starve interactive chats.
	releaseSlot, slotErr := s.TryReserveRunSlot(owner.ID)
	if slotErr != nil {
		_, errCode, errMsg := ExtractErrorInfo(slotErr)
		if errCode == "" {
			errCode = "AGENT_CONCURRENCY_LIMITED"
		}
		if errMsg == "" {
			errMsg = "当前后台并发槽位已满，本次定时工作流已顺延至下一周期。"
		}
		s.failClaimedWorkflowRun(ctx, wf, wfRunID, "skipped_concurrency", errCode, errMsg, now, true)
		return false
	}

	wfItem := mapWorkflowRow(wf)
	execOpts := RunExecutionOptions{
		AllowFallback: true,
		AgentContext:  buildWorkflowAgentContext(wfItem),
	}
	created, err := s.createRunForWorkflow(ctx, owner, wfItem, execOpts)
	if err != nil {
		releaseSlot()
		_, errCode, errMsg := ExtractErrorInfo(err)
		if errCode == "" {
			errCode = "WORKFLOW_CREATE_RUN_FAILED"
		}
		if errMsg == "" {
			errMsg = fmt.Sprintf("创建定时任务失败：%v", err)
		}
		s.failClaimedWorkflowRun(ctx, wf, wfRunID, "failed", errCode, errMsg, now, true)
		return false
	}

	_ = s.repo.updateWorkflowRunRecord(ctx, wfRunID, "queued", &created.Session.ID, &created.Run.ID, nil, nil)
	_ = s.repo.updateWorkflowLastRun(ctx, wf.ID, now, "queued", &created.Run.ID, &created.Session.ID, nil)

	s.ScheduleRunWithSlot(created.Run.ID, owner, execOpts, releaseSlot)
	return true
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
	if err := s.repo.syncWorkflowStatusByAgentRun(syncCtx, runID, status, errMsg); err != nil {
		slog.WarnContext(syncCtx, "agent_workflow_status_sync_failed",
			slog.String("run_id", runID),
			slog.String("status", status),
			slog.String("error", err.Error()),
		)
	}
}
