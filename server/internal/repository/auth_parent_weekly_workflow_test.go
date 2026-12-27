package repository

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestNextDefaultParentWeeklyReportRunAt_Friday1900AsiaShanghai(t *testing.T) {
	loc, err := time.LoadLocation(DefaultParentWeeklyReportTimezone)
	if err != nil {
		loc = time.FixedZone("CST", 8*3600)
	}

	// 周三 10:00 -> 本周五 19:00
	wed := time.Date(2026, 12, 23, 10, 0, 0, 0, loc)
	gotWed := NextDefaultParentWeeklyReportRunAt(wed).In(loc)
	if gotWed.Weekday() != time.Friday || gotWed.Hour() != 19 || gotWed.Minute() != 0 || gotWed.Day() != 25 {
		t.Fatalf("周三应指向本周五 19:00，实际=%s", gotWed.Format(time.RFC3339))
	}

	// 周五 19:00 整 -> 下周五 19:00（严格在 now 之后）
	friExact := time.Date(2026, 12, 25, 19, 0, 0, 0, loc)
	gotFriExact := NextDefaultParentWeeklyReportRunAt(friExact).In(loc)
	if gotFriExact.Weekday() != time.Friday || gotFriExact.Hour() != 19 || gotFriExact.Day() != 1 || gotFriExact.Month() != time.January {
		t.Fatalf("周五 19:00 整应顺延至下周五 19:00，实际=%s", gotFriExact.Format(time.RFC3339))
	}

	// 周日 20:00 -> 下周五 19:00
	sun := time.Date(2026, 12, 27, 20, 0, 0, 0, loc)
	gotSun := NextDefaultParentWeeklyReportRunAt(sun).In(loc)
	if gotSun.Weekday() != time.Friday || gotSun.Hour() != 19 || !gotSun.After(sun) {
		t.Fatalf("周日 20:00 应指向下周五 19:00，实际=%s", gotSun.Format(time.RFC3339))
	}
}

func TestDefaultParentWeeklyReportCronStaggering_DeterministicAndDistributed(t *testing.T) {
	loc, err := time.LoadLocation(DefaultParentWeeklyReportTimezone)
	if err != nil {
		loc = time.FixedZone("CST", 8*3600)
	}

	// 空字符串回退至 0 分钟位
	if got := DefaultParentWeeklyReportCronForStudent(""); got != DefaultParentWeeklyReportCron {
		t.Fatalf("empty studentID should fall back to %q, got %q", DefaultParentWeeklyReportCron, got)
	}

	// 300 个不同学生应确定性均匀分布于 0–59 分钟位，覆盖绝大部分分钟桶
	seenMinutes := make(map[int]int)
	for i := range 300 {
		sid := fmt.Sprintf("usr_stu_stagger_%03d", i)
		m1 := DefaultParentWeeklyReportMinute(sid)
		m2 := DefaultParentWeeklyReportMinute("  " + sid + "  ")
		if m1 != m2 {
			t.Fatalf("expected deterministic minute for %q, got %d vs %d", sid, m1, m2)
		}
		if m1 < 0 || m1 > 59 {
			t.Fatalf("minute out of range [0,59] for %q: %d", sid, m1)
		}
		wantCron := fmt.Sprintf("%d 19 * * 5", m1)
		if gotCron := DefaultParentWeeklyReportCronForStudent(sid); gotCron != wantCron {
			t.Fatalf("unexpected staggered cron for %q: got %q want %q", sid, gotCron, wantCron)
		}
		seenMinutes[m1]++
	}
	if len(seenMinutes) < 50 {
		t.Fatalf("expected staggered minutes to spread across >=50 distinct buckets in [0,59], got %d", len(seenMinutes))
	}

	// 周五 19:15 基准：分钟位 10 应落到下周五 19:10，分钟位 30 应落到本周五 19:30
	fri1915 := time.Date(2026, 12, 25, 19, 15, 0, 0, loc)
	got10 := NextDefaultParentWeeklyReportRunAtForMinute(fri1915, 10).In(loc)
	if got10.Weekday() != time.Friday || got10.Hour() != 19 || got10.Minute() != 10 || got10.Day() != 1 {
		t.Fatalf("expected minute=10 at Fri 19:15 to point to next Fri 19:10, got %s", got10.Format(time.RFC3339))
	}
	got30 := NextDefaultParentWeeklyReportRunAtForMinute(fri1915, 30).In(loc)
	if got30.Weekday() != time.Friday || got30.Hour() != 19 || got30.Minute() != 30 || got30.Day() != 25 {
		t.Fatalf("expected minute=30 at Fri 19:15 to point to same Fri 19:30, got %s", got30.Format(time.RFC3339))
	}
}

func TestAuthRepo_DefaultParentWeeklyWorkflowOnLinkAndBackfill_PG(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL 未设置，跳过 PostgreSQL 集成测试")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	defer pool.Close()

	migDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migDir); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	suffix := fmt.Sprintf("pwwf_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	parentID := "usr_par_" + suffix
	studentID := "usr_stu_" + suffix
	student2ID := "usr_stu2_" + suffix
	codeID := "plc_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM agent_workflows WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM parent_student_links WHERE parent_user_id = $1`, parentID)
		_, _ = pool.Exec(cCtx, `DELETE FROM parent_link_codes WHERE id = $1`, codeID)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '自动周报学校', 'Auto Report School')`, schoolID, "code_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		VALUES
			($1, $4, $1 || '@test.edu', '测试家长', 'Test Parent', 'parent', 'active'),
			($2, $4, $2 || '@test.edu', '测试学生一', 'Test Student 1', 'student', 'active'),
			($3, $4, $3 || '@test.edu', '测试学生二', 'Test Student 2', 'student', 'active')`,
		parentID, studentID, student2ID, schoolID,
	); err != nil {
		t.Fatalf("insert users: %v", err)
	}
	now := time.Now().UTC()
	if _, err := pool.Exec(ctx, `
		INSERT INTO parent_link_codes (id, student_user_id, code, created_by, is_used, max_uses, use_count, expires_at, created_at)
		VALUES ($1, $2, $3, $2, 0, 5, 0, $4, $5)`,
		codeID, studentID, "CODE"+suffix[len(suffix)-6:], now.Add(24*time.Hour), now,
	); err != nil {
		t.Fatalf("insert parent_link_codes: %v", err)
	}

	repo := NewAuthRepository(pool)
	// 1. 首次绑定应自动初始化每周五 19:00 的 parent_weekly_growth_brief
	if err := repo.RedeemParentLinkCode(ctx, "psl_"+suffix, codeID, parentID, studentID, "mother", now); err != nil {
		t.Fatalf("RedeemParentLinkCode: %v", err)
	}

	var wfID, cronExpr, tz string
	var enabled bool
	if err := pool.QueryRow(ctx, `
		SELECT id, cron_expr, timezone, enabled
		FROM agent_workflows
		WHERE school_id = $1 AND user_id = $2 AND student_id = $3 AND template_type = $4`,
		schoolID, parentID, studentID, DefaultParentWeeklyReportTemplate,
	).Scan(&wfID, &cronExpr, &tz, &enabled); err != nil {
		t.Fatalf("expected default weekly report workflow after RedeemParentLinkCode: %v", err)
	}
	wantCron1 := DefaultParentWeeklyReportCronForStudent(studentID)
	if !enabled || cronExpr != wantCron1 || tz != DefaultParentWeeklyReportTimezone {
		t.Fatalf("unexpected default workflow: enabled=%v cron=%q wantCron=%q tz=%q", enabled, cronExpr, wantCron1, tz)
	}

	// 2. 家长手动关闭后，幂等补齐与重复绑定不得强行覆盖或重新开启
	if _, err := pool.Exec(ctx, `UPDATE agent_workflows SET enabled = FALSE, cron_expr = '0 19 * * 0' WHERE id = $1`, wfID); err != nil {
		t.Fatalf("disable workflow: %v", err)
	}
	if err := repo.RedeemParentLinkCode(ctx, "psl_dup_"+suffix, codeID, parentID, studentID, "mother", now); err != nil {
		t.Fatalf("idempotent RedeemParentLinkCode: %v", err)
	}
	// 3. 存量直插的第二个孩子绑定关系应由 EnsureDefaultParentWeeklyWorkflowsBackfill 幂等补齐
	if _, err := pool.Exec(ctx, `
		INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary)
		VALUES ($1, $2, $3, 'mother', 1)`,
		"psl2_"+suffix, parentID, student2ID,
	); err != nil {
		t.Fatalf("insert second parent_student_link: %v", err)
	}
	created, err := repo.EnsureDefaultParentWeeklyWorkflowsBackfill(ctx, now)
	if err != nil {
		t.Fatalf("EnsureDefaultParentWeeklyWorkflowsBackfill: %v", err)
	}
	if created < 1 {
		t.Fatalf("expected at least 1 backfilled workflow, got %d", created)
	}
	// 再次执行补齐必须幂等不新增重复行
	var countStu1, countStu2 int
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM agent_workflows WHERE user_id = $1 AND student_id = $2 AND template_type = $3`, parentID, studentID, DefaultParentWeeklyReportTemplate).Scan(&countStu1)
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM agent_workflows WHERE user_id = $1 AND student_id = $2 AND template_type = $3`, parentID, student2ID, DefaultParentWeeklyReportTemplate).Scan(&countStu2)
	if countStu1 != 1 || countStu2 != 1 {
		t.Fatalf("expected exactly 1 workflow per linked child, got stu1=%d stu2=%d", countStu1, countStu2)
	}
	var stillDisabled bool
	var customCron string
	_ = pool.QueryRow(ctx, `SELECT enabled, cron_expr FROM agent_workflows WHERE id = $1`, wfID).Scan(&stillDisabled, &customCron)
	if stillDisabled || customCron != "0 19 * * 0" {
		t.Fatalf("expected manually modified workflow to remain disabled with custom cron, got enabled=%v cron=%q", stillDisabled, customCron)
	}
	// 验证 SQL 回填的第二个孩子 Cron 与 Go 确定性错峰哈希完全一致，且再次回填幂等返回 0
	var backfilledCron string
	if err := pool.QueryRow(ctx, `SELECT cron_expr FROM agent_workflows WHERE user_id = $1 AND student_id = $2 AND template_type = $3`, parentID, student2ID, DefaultParentWeeklyReportTemplate).Scan(&backfilledCron); err != nil {
		t.Fatalf("query backfilled workflow cron: %v", err)
	}
	wantCron2 := DefaultParentWeeklyReportCronForStudent(student2ID)
	if backfilledCron != wantCron2 {
		t.Fatalf("SQL backfill staggered cron mismatch: got %q want %q", backfilledCron, wantCron2)
	}
	createdAgain, err := repo.EnsureDefaultParentWeeklyWorkflowsBackfill(ctx, now)
	if err != nil {
		t.Fatalf("idempotent second EnsureDefaultParentWeeklyWorkflowsBackfill: %v", err)
	}
	if createdAgain != 0 {
		t.Fatalf("expected 0 new rows on idempotent second backfill, got %d", createdAgain)
	}
}
