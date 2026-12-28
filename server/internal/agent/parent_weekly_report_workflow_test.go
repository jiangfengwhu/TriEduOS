package agent

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestParentWeeklyGrowthBriefTemplate_MatchesRepositoryDefaults(t *testing.T) {
	tpl, ok := lookupWorkflowTemplate(TemplateParentWeeklyGrowthBrief)
	if !ok {
		t.Fatalf("expected TemplateParentWeeklyGrowthBrief to be registered")
	}
	if string(tpl.TemplateType) != repository.DefaultParentWeeklyReportTemplate {
		t.Fatalf("template type mismatch: agent=%q repo=%q", tpl.TemplateType, repository.DefaultParentWeeklyReportTemplate)
	}
	if tpl.DefaultCronExpr != repository.DefaultParentWeeklyReportCron {
		t.Fatalf("cron mismatch: agent=%q repo=%q", tpl.DefaultCronExpr, repository.DefaultParentWeeklyReportCron)
	}
	if tpl.DefaultTimezone != repository.DefaultParentWeeklyReportTimezone {
		t.Fatalf("timezone mismatch: agent=%q repo=%q", tpl.DefaultTimezone, repository.DefaultParentWeeklyReportTimezone)
	}
}

func TestParentWeeklyReportWorkflow_PersistsReportAndNotifiesParent_PG(t *testing.T) {
	pool := openAgentTestDB(t)
	ctx := context.Background()

	suffix := fmt.Sprintf("pwr_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	parentID := "usr_par_" + suffix
	studentID := "usr_stu_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM notifications WHERE user_id = $1`, parentID)
		_, _ = pool.Exec(cCtx, `DELETE FROM parent_weekly_reports WHERE parent_user_id = $1`, parentID)
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_workflow_runs WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_workflows WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM parent_student_links WHERE parent_user_id = $1`, parentID)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '周报闭环学校', 'Weekly Loop School')`, schoolID, "code_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		VALUES
			($1, $3, $1 || '@test.edu', '周报家长', 'Weekly Parent', 'parent', 'active'),
			($2, $3, $2 || '@test.edu', '周报孩子', 'Weekly Student', 'student', 'active')`,
		parentID, studentID, schoolID,
	); err != nil {
		t.Fatalf("insert users: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary)
		VALUES ($1, $2, $3, 'mother', 1)`,
		"psl_"+suffix, parentID, studentID,
	); err != nil {
		t.Fatalf("insert parent_student_links: %v", err)
	}

	aiReg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	aiRepo := repository.NewAIRepository(pool)
	aiSvc := service.NewAIService(aiReg, aiRepo, nil, nil, nil)
	authRepo := repository.NewAuthRepository(pool)

	rt := NewRuntimeService(aiReg, NewDefaultToolRegistry(), &ServiceBundle{
		Pool:     pool,
		AuthRepo: authRepo,
		AISvc:    aiSvc,
	})
	t.Cleanup(func() {
		shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = rt.Shutdown(shutCtx)
	})

	parentUser := &auth.AuthUser{
		ID:              parentID,
		SchoolID:        schoolID,
		Role:            "parent",
		Email:           parentID + "@test.edu",
		DisplayName:     "周报家长",
		DisplayNameEn:   "Weekly Parent",
		PreferredLocale: "zh-CN",
	}

	wf, err := rt.CreateWorkflow(ctx, parentUser, CreateWorkflowRequest{
		Name:         "每周孩子成长简报",
		TemplateType: TemplateParentWeeklyGrowthBrief,
		CronExpr:     "0 19 * * 5",
		Timezone:     "Asia/Shanghai",
		StudentID:    &studentID,
	})
	if err != nil {
		t.Fatalf("CreateWorkflow: %v", err)
	}

	// 1. 触发调度执行：应直接调用 GenerateParentWeeklyReport 持久化写入 parent_weekly_reports 并发送温和送达通知
	past := time.Now().UTC().Add(-2 * time.Minute).Truncate(time.Second)
	if _, err := pool.Exec(ctx, `UPDATE agent_workflows SET next_run_at = $1 WHERE id = $2`, past, wf.ID); err != nil {
		t.Fatalf("backdate next_run_at: %v", err)
	}
	dispatched := rt.ProcessDueWorkflows(ctx, time.Now().UTC())
	if dispatched != 1 {
		t.Fatalf("expected 1 dispatched parent weekly workflow, got %d", dispatched)
	}

	// 等待异步后台任务完成
	deadline := time.Now().Add(10 * time.Second)
	var lastStatus string
	for time.Now().Before(deadline) {
		_ = pool.QueryRow(ctx, `SELECT COALESCE(last_run_status, '') FROM agent_workflows WHERE id = $1`, wf.ID).Scan(&lastStatus)
		if lastStatus == "completed" {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if lastStatus != "completed" {
		t.Fatalf("expected workflow last_run_status=completed, got %q", lastStatus)
	}

	// 2. 再次手动触发同一周期：SaveParentWeeklyReport 幂等更新，不得产生重复行
	trigRes, err := rt.TriggerWorkflowNow(ctx, parentUser, wf.ID, RunExecutionOptions{}, nil)
	if err != nil {
		t.Fatalf("TriggerWorkflowNow: %v", err)
	}
	if trigRes.WorkflowRun.Status != "completed" {
		t.Fatalf("expected manual trigger status=completed, got %q", trigRes.WorkflowRun.Status)
	}

	var reportCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM parent_weekly_reports WHERE parent_user_id = $1 AND student_user_id = $2`, parentID, studentID).Scan(&reportCount); err != nil {
		t.Fatalf("count parent_weekly_reports: %v", err)
	}
	if reportCount != 1 {
		t.Fatalf("expected exactly 1 idempotent parent_weekly_reports row, got %d", reportCount)
	}

	var notifTitle, notifSev, notifTarget string
	if err := pool.QueryRow(ctx, `
		SELECT title, severity, target_view
		FROM notifications
		WHERE user_id = $1 AND category = 'agent'
		ORDER BY created_at DESC
		LIMIT 1`, parentID,
	).Scan(&notifTitle, &notifSev, &notifTarget); err != nil {
		t.Fatalf("query parent weekly report ready notification: %v", err)
	}
	if notifSev != "info" || notifTarget != "weekly-reports" || !strings.Contains(notifTitle, "成长周报") {
		t.Fatalf("unexpected weekly report notification: title=%q sev=%q target=%q", notifTitle, notifSev, notifTarget)
	}
}

func TestLoadWorkflowOwnerUser_ResolvesDemoFromSchoolAndDemoIDs_PG(t *testing.T) {
	pool := openAgentTestDB(t)
	ctx := context.Background()

	suffix := fmt.Sprintf("owner_demo_%d", time.Now().UnixNano())
	normalSchoolID := "sch_norm_" + suffix
	demoSchoolID := "sch_demo_" + suffix
	normalUserID := "usr_norm_" + suffix
	demoSchoolUserID := "usr_ds_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE id IN ($1, $2)`, normalUserID, demoSchoolUserID)
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id IN ($1, $2)`, normalSchoolID, demoSchoolID)
	})

	if _, err := pool.Exec(ctx, `
		INSERT INTO schools (id, code, name, name_en, is_demo)
		VALUES
			($1, 'code_' || $1, '正式学校', 'Normal School', FALSE),
			($2, 'code_' || $2, '演示学校', 'Demo School', TRUE)`,
		normalSchoolID, demoSchoolID,
	); err != nil {
		t.Fatalf("insert schools: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		VALUES
			($1, $3, $1 || '@test.edu', '正式家长', 'Normal Parent', 'parent', 'active'),
			($2, $4, $2 || '@test.edu', '演示校家长', 'Demo School Parent', 'parent', 'active')`,
		normalUserID, demoSchoolUserID, normalSchoolID, demoSchoolID,
	); err != nil {
		t.Fatalf("insert users: %v", err)
	}

	repo := newRuntimeRepo(pool)

	normalOwner, err := repo.loadWorkflowOwnerUser(ctx, normalUserID, normalSchoolID)
	if err != nil {
		t.Fatalf("loadWorkflowOwnerUser(normal): %v", err)
	}
	if normalOwner == nil || normalOwner.IsDemo {
		t.Fatalf("expected non-demo owner for formal school, got %+v", normalOwner)
	}

	demoSchoolOwner, err := repo.loadWorkflowOwnerUser(ctx, demoSchoolUserID, demoSchoolID)
	if err != nil {
		t.Fatalf("loadWorkflowOwnerUser(demo school): %v", err)
	}
	if demoSchoolOwner == nil || !demoSchoolOwner.IsDemo {
		t.Fatalf("expected IsDemo=true for user in demo school, got %+v", demoSchoolOwner)
	}
}
