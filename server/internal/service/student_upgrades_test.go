package service

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestFormatMistakeItem_IncludesSchedulePreviewAndTextbookTitles(t *testing.T) {
	now := time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	row := repository.MistakeRow{
		ID:              "mst_test_1",
		SchoolID:        "sch_1",
		StudentUserID:   "stu_1",
		Subject:         "数学",
		KnowledgePoint:  "二次函数",
		QuestionText:    "求顶点坐标",
		Difficulty:      "medium",
		MasteryStatus:   "unmastered",
		SourceType:      "manual",
		TextbookID:      strPtr("tb_1"),
		ChapterID:       strPtr("ch_1"),
		TextbookTitle:   strPtr("九年级数学上册"),
		TextbookTitleEn: strPtr("Grade 9 Math Vol.1"),
		ChapterTitle:    strPtr("第二十二章 二次函数"),
		ChapterTitleEn:  strPtr("Chapter 22 Quadratic Functions"),
		CreatedAt:       now,
		UpdatedAt:       now,
	}

	item := formatMistakeItem(row, now)
	previews, ok := item["schedulePreview"].(map[int]FSRSPreviewOption)
	if !ok || len(previews) != 4 {
		t.Fatalf("expected 4 schedulePreview options in formatMistakeItem, got %T (%v)", item["schedulePreview"], item["schedulePreview"])
	}
	for _, r := range []int{1, 2, 3, 4} {
		if _, exists := previews[r]; !exists {
			t.Fatalf("expected schedulePreview to contain rating %d", r)
		}
	}
	if got := item["textbookTitle"].(*string); got == nil || *got != "九年级数学上册" {
		t.Fatalf("expected textbookTitle to be populated, got %v", got)
	}
	if got := item["chapterTitleEn"].(*string); got == nil || *got != "Chapter 22 Quadratic Functions" {
		t.Fatalf("expected chapterTitleEn to be populated, got %v", got)
	}
}

func TestMergeMistakeUpdate_PointerClearAndTextbookRebind(t *testing.T) {
	existing := repository.MistakeRow{
		Subject:        "数学",
		KnowledgePoint: "二次函数",
		QuestionText:   "原题干",
		StudentAnswer:  "原错答",
		CorrectAnswer:  "原正解",
		ErrorReason:    "粗心",
		Difficulty:     "medium",
		MasteryStatus:  "unmastered",
		Notes:          "原笔记",
		TextbookID:     strPtr("tb_old"),
		ChapterID:      strPtr("ch_old"),
	}

	// 1. Partial update (only masteryStatus) must NOT clear omitted fields
	var partial UpdateMistakeInput
	if err := json.Unmarshal([]byte(`{"masteryStatus":"reviewing"}`), &partial); err != nil {
		t.Fatalf("unmarshal partial: %v", err)
	}
	res1 := mergeMistakeUpdate(existing, partial)
	if res1.MasteryStatus != "reviewing" {
		t.Fatalf("expected masteryStatus=reviewing, got %s", res1.MasteryStatus)
	}
	if res1.StudentAnswer != "原错答" || res1.Notes != "原笔记" {
		t.Fatalf("omitted text fields must be preserved: %+v", res1)
	}
	if res1.TextbookID == nil || *res1.TextbookID != "tb_old" || res1.ChapterID == nil || *res1.ChapterID != "ch_old" {
		t.Fatalf("omitted textbook/chapter links must be preserved: %+v", res1)
	}

	// 2. Explicit empty strings clear optional text and unbind textbook/chapter to nil
	var clearIn UpdateMistakeInput
	if err := json.Unmarshal([]byte(`{"studentAnswer":"","notes":"","textbookId":"","chapterId":""}`), &clearIn); err != nil {
		t.Fatalf("unmarshal clear: %v", err)
	}
	res2 := mergeMistakeUpdate(existing, clearIn)
	if res2.StudentAnswer != "" || res2.Notes != "" {
		t.Fatalf("expected empty studentAnswer and notes, got %+v", res2)
	}
	if res2.TextbookID != nil || res2.ChapterID != nil {
		t.Fatalf("expected nil textbookId and chapterId after clearing, got %v / %v", res2.TextbookID, res2.ChapterID)
	}

	// 3. Rebinding textbookId and chapterId
	var rebindIn UpdateMistakeInput
	if err := json.Unmarshal([]byte(`{"textbookId":"tb_new","chapterId":"ch_new"}`), &rebindIn); err != nil {
		t.Fatalf("unmarshal rebind: %v", err)
	}
	res3 := mergeMistakeUpdate(existing, rebindIn)
	if res3.TextbookID == nil || *res3.TextbookID != "tb_new" || res3.ChapterID == nil || *res3.ChapterID != "ch_new" {
		t.Fatalf("expected rebound textbookId/chapterId, got %v / %v", res3.TextbookID, res3.ChapterID)
	}
}

func TestTimezoneNaturalDaySplitting_AsiaShanghaiAndFallback(t *testing.T) {
	// Valid timezone
	name, loc := repository.ResolveTimezone("Asia/Shanghai")
	if name != "Asia/Shanghai" || loc == nil {
		t.Fatalf("expected Asia/Shanghai, got %q / %v", name, loc)
	}
	// Invalid / SQL-injection / Local / empty all safely fall back to Asia/Shanghai
	for _, bad := range []string{"", "   ", "Local", "Invalid/Zone", "UTC'; DROP TABLE users;--"} {
		gotName, gotLoc := repository.ResolveTimezone(bad)
		if gotName != "Asia/Shanghai" || gotLoc == nil {
			t.Fatalf("expected fallback Asia/Shanghai for %q, got %q / %v", bad, gotName, gotLoc)
		}
	}

	// UTC 2026-12-24T17:00:00Z == Beijing 2026-12-25 01:00:00+08:00
	utcTime := time.Date(2026, 12, 24, 17, 0, 0, 0, time.UTC)
	shanghaiNow := utcTime.In(loc)

	activeDates := map[string]struct{}{
		"2026-12-25": {},
		"2026-12-24": {},
	}
	streak, checkedInToday := ComputeStudyStreak(activeDates, shanghaiNow)
	if streak != 2 || !checkedInToday {
		t.Fatalf("expected streak=2 and checkedInToday=true in Asia/Shanghai, got (%d, %v)", streak, checkedInToday)
	}

	assignments := []map[string]any{
		{
			"submissionStatus": "submitted",
			"submittedAt":      "2026-12-24T17:00:00Z", // 01:00 on Dec 25 in Beijing
		},
	}
	goal := ComputeDailyGoal(assignments, 1, 0, shanghaiNow)
	if goal.CompletedAssignmentsToday != 1 || goal.Completed != 2 || goal.Total != 2 {
		t.Fatalf("expected early-morning Beijing submission counted on 2026-12-25, got %+v", goal)
	}

	dayCounts := map[string]int{"2026-12-25": 3, "2026-12-24": 2}
	if revStreak := repository.ComputeReviewStreakDays(dayCounts, shanghaiNow); revStreak != 2 {
		t.Fatalf("expected review streak=2 in Asia/Shanghai, got %d", revStreak)
	}
	series := repository.BuildLast7DaysSeries(dayCounts, shanghaiNow)
	if len(series) != 7 || series[6].Date != "2026-12-25" || series[6].Count != 3 {
		t.Fatalf("expected 7-day series ending on 2026-12-25 with count 3, got %+v", series)
	}
}

func TestBKTAuthoritativeThresholds_080And055(t *testing.T) {
	if got := ClassifyMasteryBand(0.80); got != "mastered" {
		t.Fatalf("expected 0.80 => mastered, got %s", got)
	}
	if got := ClassifyMasteryBand(0.799); got != "developing" {
		t.Fatalf("expected 0.799 => developing, got %s", got)
	}
	if got := ClassifyMasteryBand(0.55); got != "developing" {
		t.Fatalf("expected 0.55 => developing, got %s", got)
	}
	if got := ClassifyMasteryBand(0.549); got != "weak" {
		t.Fatalf("expected 0.549 => weak, got %s", got)
	}
}

func TestStudentUpgrades_PostgresIntegration(t *testing.T) {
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

	// 1. Verify ListRegions returns non-negative TextbookCount & SubjectCount
	tbRepo := repository.NewTextbookRepository(pool)
	regions, err := tbRepo.ListRegions(ctx)
	if err != nil {
		t.Fatalf("ListRegions: %v", err)
	}
	if len(regions) == 0 {
		t.Fatalf("expected seeded curriculum_regions, got 0")
	}
	totalTb := 0
	for _, r := range regions {
		if r.TextbookCount < 0 || r.SubjectCount < 0 {
			t.Fatalf("expected non-negative counts for region %s, got %+v", r.Code, r)
		}
		totalTb += r.TextbookCount
	}
	if totalTb == 0 {
		t.Fatalf("expected seeded textbooks across regions, got total=0")
	}

	// 2. Verify MistakeService UpdateMistake clears fields, rebinds/unbinds textbook, and returns titles
	var studentID, schoolID string
	if err := pool.QueryRow(ctx, `SELECT id, school_id FROM users WHERE role = 'student' LIMIT 1`).Scan(&studentID, &schoolID); err != nil {
		t.Fatalf("load demo student: %v", err)
	}
	var tbID, chID string
	_ = pool.QueryRow(ctx, `SELECT tb.id, tc.id FROM textbooks tb JOIN textbook_chapters tc ON tc.textbook_id = tb.id LIMIT 1`).Scan(&tbID, &chID)

	student := &auth.AuthUser{ID: studentID, SchoolID: schoolID, Role: "student"}
	mistakeRepo := repository.NewMistakeRepository(pool)
	mistakeSvc := NewMistakeService(mistakeRepo)

	created, err := mistakeSvc.CreateMistake(ctx, student, MistakeInput{
		Subject:        "数学",
		KnowledgePoint: "二次函数",
		QuestionText:   "测试题干：求 y=x^2-2x 的最小值",
		StudentAnswer:  "0",
		CorrectAnswer:  "-1",
		Notes:          "初始笔记",
		TextbookID:     &tbID,
		ChapterID:      &chID,
	})
	if err != nil {
		t.Fatalf("CreateMistake: %v", err)
	}
	mistakeID := created["id"].(string)
	defer func() { _ = mistakeSvc.DeleteMistake(ctx, student, mistakeID) }()

	if tbTitle, _ := created["textbookTitle"].(*string); tbID != "" && (tbTitle == nil || *tbTitle == "") {
		t.Fatalf("expected textbookTitle from LEFT JOIN, got %v", created["textbookTitle"])
	}
	if previews, ok := created["schedulePreview"].(map[int]FSRSPreviewOption); !ok || len(previews) != 4 {
		t.Fatalf("expected 4 schedulePreview items on CreateMistake, got %T", created["schedulePreview"])
	}

	var clearInput UpdateMistakeInput
	_ = json.Unmarshal([]byte(`{"studentAnswer":"","notes":"","textbookId":"","chapterId":""}`), &clearInput)
	updated, err := mistakeSvc.UpdateMistake(ctx, student, mistakeID, clearInput)
	if err != nil {
		t.Fatalf("UpdateMistake clear: %v", err)
	}
	if updated["studentAnswer"] != "" || updated["notes"] != "" {
		t.Fatalf("expected cleared studentAnswer and notes, got %v / %v", updated["studentAnswer"], updated["notes"])
	}
	if tbPtr, _ := updated["textbookId"].(*string); tbPtr != nil {
		t.Fatalf("expected textbookId nil after unbind, got %v", *tbPtr)
	}

	// 3. Verify GetReviewStats handles invalid tz without SQL error
	if _, err := mistakeSvc.GetReviewStats(ctx, student, "Invalid/TZ'; DROP TABLE users;--"); err != nil {
		t.Fatalf("GetReviewStats should safely fallback invalid tz, got err: %v", err)
	}

	// 4. Verify SubmitPracticeSession without mistakeId updates BKT mastery for matched node and does not pollute for unmatched node
	var matchedNodeID, matchedNodeName string
	if err := pool.QueryRow(ctx, `SELECT id, name_zh FROM knowledge_nodes LIMIT 1`).Scan(&matchedNodeID, &matchedNodeName); err == nil && matchedNodeID != "" {
		var beforeAttempts int
		_ = pool.QueryRow(ctx, `SELECT attempts FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`, studentID, matchedNodeID).Scan(&beforeAttempts)

		sessID := auth.NewID("prc", 10)
		qJSON := `[{"id":"q1","prompt":"1+1=?","type":"single_choice","options":["A. 2","B. 3"],"referenceAnswer":"A","points":10}]`
		_, err := pool.Exec(ctx,
			`INSERT INTO student_practice_sessions (id, school_id, student_user_id, mistake_id, subject, knowledge_point, title, questions_json, answers_json, max_score, status, created_at)
			 VALUES ($1, $2, $3, NULL, '数学', $4, '章节专项测试', $5, '[]', 100, 'in_progress', NOW())`,
			sessID, schoolID, studentID, matchedNodeName, qJSON,
		)
		if err != nil {
			t.Fatalf("insert practice session: %v", err)
		}
		defer func() { _, _ = pool.Exec(ctx, `DELETE FROM student_practice_sessions WHERE id = $1`, sessID) }()

		var subIn SubmitPracticeInput
		_ = json.Unmarshal([]byte(`{"answers":[{"questionId":"q1","answer":"A"}]}`), &subIn)
		subRes, err := mistakeSvc.SubmitPracticeSession(ctx, student, sessID, subIn)
		if err != nil {
			t.Fatalf("SubmitPracticeSession: %v", err)
		}
		if subRes["masteryUpdate"] == nil {
			t.Fatalf("expected masteryUpdate for matched knowledge point without mistakeId")
		}
		var afterAttempts int
		_ = pool.QueryRow(ctx, `SELECT attempts FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`, studentID, matchedNodeID).Scan(&afterAttempts)
		if afterAttempts != beforeAttempts+1 {
			t.Fatalf("expected attempts to increment from %d to %d, got %d", beforeAttempts, beforeAttempts+1, afterAttempts)
		}
	}

	// Unmatched knowledge point must NOT pollute any node
	obs, err := RecordKnowledgeObservation(ctx, pool, KnowledgeObservationInput{
		StudentID:          studentID,
		SchoolID:           schoolID,
		KnowledgePointName: "完全不存在的虚构知识点XYZ_99999",
		IsCorrect:          true,
	})
	if err != nil || obs != nil {
		t.Fatalf("expected nil result for unmatched knowledge point, got obs=%+v err=%v", obs, err)
	}
}
