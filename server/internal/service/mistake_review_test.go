package service

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestClampElapsedMs(t *testing.T) {
	if got := clampElapsedMs(nil); got != nil {
		t.Fatalf("expected nil for nil input, got %v", *got)
	}
	zero := 0
	if got := clampElapsedMs(&zero); got != nil {
		t.Fatalf("expected nil for 0ms, got %v", *got)
	}
	neg := -500
	if got := clampElapsedMs(&neg); got != nil {
		t.Fatalf("expected nil for negative ms, got %v", *got)
	}
	normal := 12500
	if got := clampElapsedMs(&normal); got == nil || *got != 12500 {
		t.Fatalf("expected 12500, got %v", got)
	}
	huge := 9999999
	if got := clampElapsedMs(&huge); got == nil || *got != maxReviewElapsedMs {
		t.Fatalf("expected clamped %d, got %v", maxReviewElapsedMs, got)
	}
}

func TestValidateUndoReviewWindow(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	if !ValidateUndoReviewWindow(now.Add(-2*time.Minute), now) {
		t.Fatalf("expected 2m ago to be within undo window")
	}
	if !ValidateUndoReviewWindow(now.Add(-5*time.Minute), now) {
		t.Fatalf("expected exactly 5m ago to be within undo window")
	}
	if ValidateUndoReviewWindow(now.Add(-5*time.Minute-time.Second), now) {
		t.Fatalf("expected 5m1s ago to be outside undo window")
	}
}

func TestComputeReviewStreakAndLast7Days(t *testing.T) {
	now := time.Date(2026, 12, 24, 15, 30, 0, 0, time.UTC)

	dayCounts := map[string]int{
		"2026-12-24": 5,
		"2026-12-23": 3,
		"2026-12-22": 2,
		"2026-12-20": 4, // gap on 12-21
	}
	if streak := repository.ComputeReviewStreakDays(dayCounts, now); streak != 3 {
		t.Fatalf("expected streak=3, got %d", streak)
	}

	// If today has 0 reviews, streak still counts consecutive days ending yesterday
	yesterdayCounts := map[string]int{
		"2026-12-23": 2,
		"2026-12-22": 1,
	}
	if streak := repository.ComputeReviewStreakDays(yesterdayCounts, now); streak != 2 {
		t.Fatalf("expected yesterday streak=2, got %d", streak)
	}

	if streak := repository.ComputeReviewStreakDays(map[string]int{}, now); streak != 0 {
		t.Fatalf("expected empty streak=0, got %d", streak)
	}

	series := repository.BuildLast7DaysSeries(dayCounts, now)
	if len(series) != 7 {
		t.Fatalf("expected 7 days, got %d", len(series))
	}
	if series[0].Date != "2026-12-18" || series[6].Date != "2026-12-24" || series[6].Count != 5 {
		t.Fatalf("unexpected 7-day series: %+v", series)
	}
}

func TestSelectDueMistakeQueue_SkipsMasteredEvenWhenOverdue(t *testing.T) {
	now := time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	past := now.Add(-48 * time.Hour)
	future := now.Add(48 * time.Hour)

	rows := []repository.MistakeRow{
		{ID: "m_mastered_overdue", MasteryStatus: "mastered", DueAt: &past, CreatedAt: past, UpdatedAt: now},
		{ID: "m_mastered_null", MasteryStatus: "mastered", DueAt: nil, CreatedAt: past, UpdatedAt: now},
		{ID: "m_mastered_future", MasteryStatus: "mastered", DueAt: &future, CreatedAt: past, UpdatedAt: now},
		{ID: "m_due_1", MasteryStatus: "unmastered", DueAt: nil, CreatedAt: past, UpdatedAt: now},
		{ID: "m_due_2", MasteryStatus: "reviewing", DueAt: &past, CreatedAt: past, UpdatedAt: now},
		{ID: "m_due_3", MasteryStatus: "unmastered", DueAt: &past, CreatedAt: now, UpdatedAt: now},
	}

	queue := selectDueMistakeQueue(rows, 2, now)
	if len(queue) != 2 {
		t.Fatalf("expected 2 due items after skipping mastered and applying limit, got %d", len(queue))
	}
	if queue[0]["id"] != "m_due_1" || queue[1]["id"] != "m_due_2" {
		t.Fatalf("unexpected queue order: %v, %v", queue[0]["id"], queue[1]["id"])
	}
}

func TestDueMistakes_OrderingFilteringAndExactCount_Postgres(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping Postgres integration test")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	var schoolID string
	if err := pool.QueryRow(ctx, `SELECT id FROM schools LIMIT 1`).Scan(&schoolID); err != nil {
		t.Fatalf("load school: %v", err)
	}

	// 创建隔离的测试学生，避免干扰演示数据并确保 >200 条待复习计数精确
	testStuID := auth.NewID("usr", 10)
	testEmail := fmt.Sprintf("due_test_%s@trieduos.test", testStuID)
	_, err = pool.Exec(
		ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		 VALUES ($1, $2, $3, '待复习测试生', 'Due Test Student', 'student', 'active')`,
		testStuID, schoolID, testEmail,
	)
	if err != nil {
		t.Fatalf("insert test student: %v", err)
	}
	defer func() {
		_, _ = pool.Exec(ctx, `DELETE FROM student_mistakes WHERE student_user_id = $1`, testStuID)
		_, _ = pool.Exec(ctx, `DELETE FROM users WHERE id = $1`, testStuID)
	}()

	now := time.Now().UTC()
	insertRow := func(id, mastery string, dueAt *time.Time, createdAt, updatedAt time.Time) {
		t.Helper()
		_, err := pool.Exec(
			ctx,
			`INSERT INTO student_mistakes (
			   id, school_id, student_user_id, subject, knowledge_point, question_text,
			   difficulty, mastery_status, source_type, practice_count, due_at, created_at, updated_at
			 ) VALUES ($1, $2, $3, '数学', 'FSRS排序测试', $4, 'medium', $5, 'manual', 0, $6, $7, $8)`,
			id, schoolID, testStuID, "题干-"+id, mastery, dueAt, createdAt, updatedAt,
		)
		if err != nil {
			t.Fatalf("insert mistake %s: %v", id, err)
		}
	}

	// 1) NULL due_at（首次待复习）应排在最前，且 created_at 更早的优先
	nullEarlyID := auth.NewID("mst", 8)
	nullLateID := auth.NewID("mst", 8)
	insertRow(nullEarlyID, "unmastered", nil, now.Add(-10*time.Hour), now.Add(-1*time.Minute))
	insertRow(nullLateID, "unmastered", nil, now.Add(-2*time.Hour), now)

	// 2) 逾期最久的排在近期逾期的之前（即使 updated_at 更早）
	oldestDue := now.Add(-72 * time.Hour)
	olderDue := now.Add(-24 * time.Hour)
	oldestDueID := auth.NewID("mst", 8)
	olderDueID := auth.NewID("mst", 8)
	insertRow(oldestDueID, "reviewing", &oldestDue, now.Add(-80*time.Hour), now.Add(-70*time.Hour))
	insertRow(olderDueID, "unmastered", &olderDue, now.Add(-30*time.Hour), now)

	// 3) 已掌握但已到期 / 未到期记录应被过滤，不计入待复习队列和总数
	masteredOverdue := now.Add(-96 * time.Hour)
	masteredFuture := now.Add(72 * time.Hour)
	futureUnmastered := now.Add(48 * time.Hour)
	masteredOverdueID := auth.NewID("mst", 8)
	insertRow(masteredOverdueID, "mastered", &masteredOverdue, now.Add(-100*time.Hour), now)
	insertRow(auth.NewID("mst", 8), "mastered", &masteredFuture, now.Add(-50*time.Hour), now)
	insertRow(auth.NewID("mst", 8), "unmastered", &futureUnmastered, now.Add(-5*time.Hour), now)

	// 4) 再插入 201 条近期到期错题，使总待复习达到 205 条（超过 LIMIT 200）
	for i := 0; i < 201; i++ {
		due := now.Add(-time.Duration(201-i) * time.Minute)
		insertRow(auth.NewID("mst", 8), "unmastered", &due, now.Add(-time.Duration(201-i)*time.Minute), now)
	}

	repo := repository.NewMistakeRepository(pool)
	svc := NewMistakeService(repo)
	student := &auth.AuthUser{ID: testStuID, SchoolID: schoolID, Role: "student"}

	// 验证精确待复习总数 = 205（2 NULL + 2 早期逾期 + 201 近期逾期，排除 2 条 mastered 与 1 条未到期）
	dueCount, err := repo.CountDueMistakes(ctx, testStuID)
	if err != nil {
		t.Fatalf("CountDueMistakes: %v", err)
	}
	if dueCount != 205 {
		t.Fatalf("expected CountDueMistakes=205, got %d", dueCount)
	}

	// 验证显式 MasteryStatus="mastered" + DueOnly=true 仍能查出已掌握到期题（不与隐式过滤冲突）
	masteredDueRows, err := repo.ListStudentMistakes(ctx, testStuID, repository.MistakeFilter{
		DueOnly:       true,
		MasteryStatus: "mastered",
	})
	if err != nil {
		t.Fatalf("ListStudentMistakes(due+mastered): %v", err)
	}
	if len(masteredDueRows) != 1 || masteredDueRows[0].ID != masteredOverdueID {
		t.Fatalf("expected 1 explicit mastered due row (%s), got %d", masteredOverdueID, len(masteredDueRows))
	}

	// 验证 GetDueMistakes 返回精确总数 205、分页 20 条，且前 4 条严格按 NULLS FIRST + due_at ASC 排列
	res, err := svc.GetDueMistakes(ctx, student, 20)
	if err != nil {
		t.Fatalf("GetDueMistakes: %v", err)
	}
	if res["totalDue"] != 205 || res["dueCount"] != 205 {
		t.Fatalf("expected totalDue=205 and dueCount=205, got totalDue=%v dueCount=%v", res["totalDue"], res["dueCount"])
	}
	items, ok := res["items"].([]map[string]any)
	if !ok || len(items) != 20 {
		t.Fatalf("expected 20 paginated due items, got %T len=%d", res["items"], len(items))
	}
	wantPrefix := []string{nullEarlyID, nullLateID, oldestDueID, olderDueID}
	for i, wantID := range wantPrefix {
		if items[i]["id"] != wantID {
			t.Fatalf("expected items[%d].id=%s, got %v", i, wantID, items[i]["id"])
		}
	}
	for _, it := range items {
		if it["masteryStatus"] == "mastered" {
			t.Fatalf("mastered item leaked into GetDueMistakes queue: %v", it["id"])
		}
	}
}
