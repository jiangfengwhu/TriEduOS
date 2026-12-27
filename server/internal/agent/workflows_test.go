package agent

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestWorkflowTemplates_RoleIsolation(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	t.Cleanup(func() { _ = rt.Shutdown(context.Background()) })

	teacherTemplates, err := rt.ListWorkflowTemplates(&auth.AuthUser{ID: "t1", SchoolID: "s1", Role: "teacher"})
	if err != nil {
		t.Fatalf("teacher ListWorkflowTemplates failed: %v", err)
	}
	if len(teacherTemplates) != 2 {
		t.Fatalf("expected 2 teacher templates, got %d", len(teacherTemplates))
	}

	parentTemplates, err := rt.ListWorkflowTemplates(&auth.AuthUser{ID: "p1", SchoolID: "s1", Role: "parent"})
	if err != nil {
		t.Fatalf("parent ListWorkflowTemplates failed: %v", err)
	}
	if len(parentTemplates) != 1 || parentTemplates[0].TemplateType != TemplateParentWeeklyGrowthBrief {
		t.Fatalf("expected 1 parent template (%s), got %+v", TemplateParentWeeklyGrowthBrief, parentTemplates)
	}

	if _, err := rt.ListWorkflowTemplates(&auth.AuthUser{ID: "st1", SchoolID: "s1", Role: "student"}); err == nil {
		t.Fatalf("expected student role to be rejected")
	} else if status, _, _ := ExtractErrorInfo(err); status != http.StatusForbidden {
		t.Fatalf("expected 403 for student role, got %d", status)
	}
}

func TestCreateWorkflow_ValidationAndRoleGuards(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	t.Cleanup(func() { _ = rt.Shutdown(context.Background()) })
	ctx := context.Background()

	teacher := &auth.AuthUser{ID: "t1", SchoolID: "s1", Role: "teacher"}
	parent := &auth.AuthUser{ID: "p1", SchoolID: "s1", Role: "parent"}
	student := &auth.AuthUser{ID: "st1", SchoolID: "s1", Role: "student"}

	// Student rejected
	if _, err := rt.CreateWorkflow(ctx, student, CreateWorkflowRequest{
		TemplateType: TemplateTeacherDailyMissingHomework,
	}); err == nil {
		t.Fatalf("expected student to be forbidden")
	}

	// Teacher cannot create parent template
	if _, err := rt.CreateWorkflow(ctx, teacher, CreateWorkflowRequest{
		TemplateType: TemplateParentWeeklyGrowthBrief,
	}); err == nil {
		t.Fatalf("expected teacher creating parent template to be forbidden")
	} else if status, _, _ := ExtractErrorInfo(err); status != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", status)
	}

	// Parent cannot create teacher template
	if _, err := rt.CreateWorkflow(ctx, parent, CreateWorkflowRequest{
		TemplateType: TemplateTeacherDailyMissingHomework,
	}); err == nil {
		t.Fatalf("expected parent creating teacher template to be forbidden")
	}

	// Parent must provide studentId
	if _, err := rt.CreateWorkflow(ctx, parent, CreateWorkflowRequest{
		TemplateType: TemplateParentWeeklyGrowthBrief,
	}); err == nil {
		t.Fatalf("expected parent without studentId to fail validation")
	} else if status, _, _ := ExtractErrorInfo(err); status != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", status)
	}

	// Invalid cron rejected
	if _, err := rt.CreateWorkflow(ctx, teacher, CreateWorkflowRequest{
		TemplateType: TemplateTeacherDailyMissingHomework,
		CronExpr:     "invalid cron",
	}); err == nil {
		t.Fatalf("expected invalid cron to fail validation")
	}

	// Invalid timezone rejected
	if _, err := rt.CreateWorkflow(ctx, teacher, CreateWorkflowRequest{
		TemplateType: TemplateTeacherDailyMissingHomework,
		Timezone:     "Invalid/Zone",
	}); err == nil {
		t.Fatalf("expected invalid timezone to fail validation")
	}
}

func TestBuildWorkflowPrompt_IncludesScopeAndCustomPrompt(t *testing.T) {
	classID := "cls_math_9a"
	p1 := BuildWorkflowPrompt(WorkflowItem{
		TemplateType: TemplateTeacherDailyMissingHomework,
		ClassID:      &classID,
		CustomPrompt: "请重点标注连续两次未交作业的同学。",
	})
	if !strings.Contains(p1, "cls_math_9a") || !strings.Contains(p1, "remind_missing_submissions") || !strings.Contains(p1, "连续两次未交作业") {
		t.Fatalf("unexpected teacher homework prompt: %s", p1)
	}

	studentID := "stu_01"
	p2 := BuildWorkflowPrompt(WorkflowItem{
		TemplateType: TemplateParentWeeklyGrowthBrief,
		StudentID:    &studentID,
	})
	if !strings.Contains(p2, "stu_01") || !strings.Contains(p2, "get_child_companion_overview") {
		t.Fatalf("unexpected parent growth prompt: %s", p2)
	}
}

func TestStartWorkflowSchedulerLoop_GracefulShutdown(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	ctx, cancel := context.WithCancel(context.Background())

	rt.StartWorkflowSchedulerLoop(ctx, 20*time.Millisecond)
	// Starting twice should be idempotent.
	rt.StartWorkflowSchedulerLoop(ctx, 20*time.Millisecond)

	time.Sleep(45 * time.Millisecond)
	cancel()

	shutCtx, shutCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer shutCancel()
	if err := rt.Shutdown(shutCtx); err != nil {
		t.Fatalf("Shutdown failed: %v", err)
	}
}

// TestWorkflowsPG_CRUD_Idempotency_And_Quota verifies full PostgreSQL 16 workflow persistence,
// multi-instance idempotency (two concurrent ProcessDueWorkflows calls), and quota skipping.
func TestWorkflowsPG_CRUD_Idempotency_And_Quota(t *testing.T) {
	pool := openAgentTestDB(t)
	ctx := context.Background()

	aiReg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	rt1 := NewRuntimeService(aiReg, NewDefaultToolRegistry(), &ServiceBundle{Pool: pool})
	rt2 := NewRuntimeService(aiReg, NewDefaultToolRegistry(), &ServiceBundle{Pool: pool})
	t.Cleanup(func() {
		shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = rt1.Shutdown(shutCtx)
		_ = rt2.Shutdown(shutCtx)
	})

	var teacher auth.AuthUser
	if err := pool.QueryRow(ctx, `
		SELECT id, school_id, role, email FROM users WHERE role = 'teacher' LIMIT 1`,
	).Scan(&teacher.ID, &teacher.SchoolID, &teacher.Role, &teacher.Email); err != nil {
		t.Fatalf("failed to load seeded teacher: %v", err)
	}

	// 1. Create workflow
	wf, err := rt1.CreateWorkflow(ctx, &teacher, CreateWorkflowRequest{
		Name:         "测试每日作业催交",
		TemplateType: TemplateTeacherDailyMissingHomework,
		CronExpr:     "0 17 * * 1-5",
		Timezone:     "Asia/Shanghai",
		CustomPrompt: "仅汇总数学作业",
	})
	if err != nil {
		t.Fatalf("CreateWorkflow failed: %v", err)
	}
	t.Cleanup(func() {
		_ = rt1.DeleteWorkflow(context.Background(), &teacher, wf.ID)
	})

	// 2. Force next_run_at into the past and run two concurrent instances simultaneously.
	past := time.Now().UTC().Add(-2 * time.Minute).Truncate(time.Second)
	if _, err := pool.Exec(ctx, `UPDATE agent_workflows SET next_run_at = $1 WHERE id = $2`, past, wf.ID); err != nil {
		t.Fatalf("failed to backdate next_run_at: %v", err)
	}

	var mu sync.Mutex
	var execCount int
	hook := func(ctx context.Context, runID string, user *auth.AuthUser, opts RunExecutionOptions) (RunItem, error) {
		mu.Lock()
		execCount++
		mu.Unlock()
		return RunItem{ID: runID, Status: "completed"}, nil
	}
	rt1.executeRunHook = hook
	rt2.executeRunHook = hook

	var wg sync.WaitGroup
	var d1, d2 int
	now := time.Now().UTC()
	wg.Add(2)
	go func() {
		defer wg.Done()
		d1 = rt1.ProcessDueWorkflows(ctx, now)
	}()
	go func() {
		defer wg.Done()
		d2 = rt2.ProcessDueWorkflows(ctx, now)
	}()
	wg.Wait()

	if d1+d2 != 1 {
		t.Fatalf("expected exactly 1 dispatched run across 2 concurrent instances, got d1=%d d2=%d", d1, d2)
	}

	// Verify DB has exactly 1 agent_workflow_runs record for this workflow.
	runs, err := rt1.ListWorkflowRuns(ctx, &teacher, wf.ID, 10)
	if err != nil {
		t.Fatalf("ListWorkflowRuns failed: %v", err)
	}
	if len(runs) != 1 || runs[0].RunID == nil {
		t.Fatalf("expected 1 workflow run with agent run_id, got %+v", runs)
	}

	// 3. Test quota rejection records skipped_quota without creating agent_runs.
	rt1.SetWorkflowQuotaChecker(func(ctx context.Context, schoolID, role string) error {
		return apierror.TooManyRequests("AI_DAILY_QUOTA_EXCEEDED", "今日学校配额已满")
	})
	past2 := time.Now().UTC().Add(-1 * time.Minute).Truncate(time.Second)
	if _, err := pool.Exec(ctx, `UPDATE agent_workflows SET next_run_at = $1 WHERE id = $2`, past2, wf.ID); err != nil {
		t.Fatalf("failed to backdate next_run_at for quota test: %v", err)
	}
	if dispatched := rt1.ProcessDueWorkflows(ctx, time.Now().UTC()); dispatched != 0 {
		t.Fatalf("expected 0 dispatched when quota exceeded, got %d", dispatched)
	}
	runsAfterQuota, err := rt1.ListWorkflowRuns(ctx, &teacher, wf.ID, 10)
	if err != nil {
		t.Fatalf("ListWorkflowRuns after quota failed: %v", err)
	}
	if len(runsAfterQuota) != 2 || runsAfterQuota[0].Status != "skipped_quota" {
		t.Fatalf("expected latest run status=skipped_quota, got %+v", runsAfterQuota)
	}

	// 4. Verify class-scoped workflow creation uses grades_classes & ClassAccessScope properly.
	var ownedClassID string
	if err := pool.QueryRow(ctx, `
		SELECT id FROM grades_classes
		WHERE school_id = $1 AND homeroom_teacher_id = $2
		LIMIT 1`,
		teacher.SchoolID, teacher.ID,
	).Scan(&ownedClassID); err != nil || ownedClassID == "" {
		t.Fatalf("expected seeded teacher %q to own a grades_classes row, got classID=%q err=%v", teacher.ID, ownedClassID, err)
	}
	classWF, err := rt1.CreateWorkflow(ctx, &teacher, CreateWorkflowRequest{
		Name:         "测试班级范围工作流",
		TemplateType: TemplateTeacherWeeklyWeaknessBrief,
		CronExpr:     "0 18 * * 5",
		Timezone:     "Asia/Shanghai",
		ClassID:      &ownedClassID,
	})
	if err != nil {
		t.Fatalf("CreateWorkflow with owned grades_classes id %q failed: %v", ownedClassID, err)
	}
	t.Cleanup(func() {
		_ = rt1.DeleteWorkflow(context.Background(), &teacher, classWF.ID)
	})
	if classWF.ClassID == nil || *classWF.ClassID != ownedClassID {
		t.Fatalf("expected workflow classId=%q, got %v", ownedClassID, classWF.ClassID)
	}

	// A teacher from another school must be forbidden from targeting this class.
	otherTeacher := &auth.AuthUser{ID: "usr_other_teacher", SchoolID: "sch_other_99", Role: "teacher"}
	if _, err := rt1.CreateWorkflow(ctx, otherTeacher, CreateWorkflowRequest{
		Name:         "跨校越权测试",
		TemplateType: TemplateTeacherWeeklyWeaknessBrief,
		ClassID:      &ownedClassID,
	}); err == nil {
		t.Fatalf("expected cross-school teacher targeting class %q to be forbidden", ownedClassID)
	} else if status, _, _ := ExtractErrorInfo(err); status != http.StatusForbidden {
		t.Fatalf("expected 403 for unauthorized class scope, got %d (%v)", status, err)
	}
}
