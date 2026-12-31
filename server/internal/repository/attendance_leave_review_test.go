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
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestBuildLeaveAttendanceSyncRows(t *testing.T) {
	t.Run("empty syncDates returns empty slices", func(t *testing.T) {
		rows := buildLeaveAttendanceSyncRows(nil, map[string][]LeaveSyncSlot{
			"2026-05-01": {{TimetableSlotID: "slot_1", PeriodLabel: "第1节"}},
		})
		if len(rows.ids) != 0 || len(rows.recordDates) != 0 || len(rows.slotIDs) != 0 || len(rows.periodLabels) != 0 {
			t.Fatalf("expected all slices empty, got %+v", rows)
		}
	})

	t.Run("expands multi-day slots, falls back to empty slot, and deduplicates keeping last", func(t *testing.T) {
		syncDates := []string{"2026-05-01", "2026-05-02", "2026-05-03", "2026-05-01"}
		slotsByDate := map[string][]LeaveSyncSlot{
			"2026-05-01": {
				{TimetableSlotID: "slot_1", PeriodLabel: "第1节(旧)"},
				{TimetableSlotID: "slot_2", PeriodLabel: "第2节"},
				{TimetableSlotID: "slot_1", PeriodLabel: "第1节(新)"},
			},
			// 2026-05-02 omitted -> fallback to empty slot
			"2026-05-03": {}, // explicit empty slice -> fallback to empty slot
		}

		rows := buildLeaveAttendanceSyncRows(syncDates, slotsByDate)
		if len(rows.ids) != 4 || len(rows.recordDates) != 4 || len(rows.slotIDs) != 4 || len(rows.periodLabels) != 4 {
			t.Fatalf("expected 4 deduplicated rows, got ids=%d dates=%d slots=%d labels=%d",
				len(rows.ids), len(rows.recordDates), len(rows.slotIDs), len(rows.periodLabels))
		}

		type wantRow struct {
			date  string
			slot  string
			label string
		}
		want := []wantRow{
			{date: "2026-05-01", slot: "slot_1", label: "第1节(新)"},
			{date: "2026-05-01", slot: "slot_2", label: "第2节"},
			{date: "2026-05-02", slot: "", label: ""},
			{date: "2026-05-03", slot: "", label: ""},
		}

		seenIDs := make(map[string]struct{}, len(rows.ids))
		for i, w := range want {
			if !strings.HasPrefix(rows.ids[i], "att_") {
				t.Fatalf("row %d: expected id prefix att_, got %q", i, rows.ids[i])
			}
			if _, dup := seenIDs[rows.ids[i]]; dup {
				t.Fatalf("row %d: duplicate generated id %q", i, rows.ids[i])
			}
			seenIDs[rows.ids[i]] = struct{}{}

			if rows.recordDates[i] != w.date || rows.slotIDs[i] != w.slot || rows.periodLabels[i] != w.label {
				t.Fatalf("row %d: got (%q, %q, %q), want (%q, %q, %q)",
					i, rows.recordDates[i], rows.slotIDs[i], rows.periodLabels[i], w.date, w.slot, w.label)
			}
		}
	})
}

func makeLeaveDateRange(startDate string, days int) []string {
	start, err := time.Parse("2006-01-02", startDate)
	if err != nil {
		panic(err)
	}
	out := make([]string, days)
	for i := range days {
		out[i] = start.AddDate(0, 0, i).Format("2006-01-02")
	}
	return out
}

func makeSlotsByDate(dates []string, slotsPerDay int) map[string][]LeaveSyncSlot {
	m := make(map[string][]LeaveSyncSlot, len(dates))
	for _, d := range dates {
		slots := make([]LeaveSyncSlot, slotsPerDay)
		for s := range slotsPerDay {
			slots[s] = LeaveSyncSlot{
				TimetableSlotID: fmt.Sprintf("slot_p%02d", s+1),
				PeriodLabel:     fmt.Sprintf("第%d节", s+1),
			}
		}
		m[d] = slots
	}
	return m
}

func seedLeaveRequestRow(t *testing.T, ctx context.Context, pool *pgxpool.Pool, lr *LeaveRequest) {
	t.Helper()
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO leave_requests (
			id, school_id, class_id, student_id, parent_id,
			leave_type, start_date, end_date, reason, status
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending')`,
		lr.ID, lr.SchoolID, lr.ClassID, lr.StudentID, lr.ParentID,
		lr.LeaveType, lr.StartDate, lr.EndDate, lr.Reason,
	); err != nil {
		t.Fatalf("seed leave_request %s: %v", lr.ID, err)
	}
}

func TestReviewLeaveRequestTx_BatchQueryCountAndSemantics(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx := context.Background()

	attRepo := NewAttendanceRepository(pool)
	studentIDs := seedExtraStudents(t, ctx, pool, "usr_lvr_stu", 3)
	reviewer := &auth.AuthUser{
		ID:            "usr_teacher_01",
		DisplayName:   "张老师",
		DisplayNameEn: "Teacher Zhang",
	}
	now := time.Date(2026, 6, 1, 9, 30, 0, 0, time.UTC)

	// Case 1: 5-day sick leave approval with mixed existing attendance statuses (present/late/absent),
	// multi-slot present on the same day (must count as 1 day), fallback day without slots,
	// existing non-empty period_label preservation when incoming label is empty, and duplicate slot dedup.
	t.Run("5_days_approved_constant_4_sql_queries", func(t *testing.T) {
		dates := makeLeaveDateRange("2026-06-01", 5)
		slotsByDate := makeSlotsByDate(dates[:4], 8)
		// Add a duplicate slot on day 0 with empty period_label to verify dedup + existing period_label preservation
		slotsByDate[dates[0]] = append(slotsByDate[dates[0]], LeaveSyncSlot{
			TimetableSlotID: "slot_p01",
			PeriodLabel:     "",
		})
		// dates[4] intentionally omitted from slotsByDate to exercise full-day fallback (timetable_slot_id = "")

		studentID := studentIDs[0]
		// Pre-seed attendance records:
		// - dates[0]: 2 'present' slots (slot_p01, slot_p02) -> counts as 1 overwritten present day
		// - dates[1]: 1 'late' and 1 'absent' slot -> counts as 0 overwritten present days
		// - dates[2]: 1 'present' on an UNMATCHED slot_other -> must NOT be counted
		// - dates[4]: 1 'present' on fallback empty slot '' -> counts as 1 overwritten present day
		// Total expected overwrittenPresentDays = 2 (dates[0] and dates[4])
		if _, err := pool.Exec(ctx, `
			INSERT INTO attendance_records (id, class_id, student_user_id, recorded_by, record_date, timetable_slot_id, period_label, status, note_zh, note_en)
			VALUES
			  ('att_seed_0a', 'cls_mid_8a', $1, 'usr_teacher_01', $2, 'slot_p01', '保留原节次名', 'present', 'old', 'old'),
			  ('att_seed_0b', 'cls_mid_8a', $1, 'usr_teacher_01', $2, 'slot_p02', '第2节', 'present', 'old', 'old'),
			  ('att_seed_1a', 'cls_mid_8a', $1, 'usr_teacher_01', $3, 'slot_p01', '第1节', 'late', 'old', 'old'),
			  ('att_seed_1b', 'cls_mid_8a', $1, 'usr_teacher_01', $3, 'slot_p02', '第2节', 'absent', 'old', 'old'),
			  ('att_seed_2a', 'cls_mid_8a', $1, 'usr_teacher_01', $4, 'slot_unmatched', '晚自习', 'present', 'old', 'old'),
			  ('att_seed_4a', 'cls_mid_8a', $1, 'usr_teacher_01', $5, '', '', 'present', 'old', 'old')
		`, studentID, dates[0], dates[1], dates[2], dates[4]); err != nil {
			t.Fatalf("seed attendance_records: %v", err)
		}

		lr := &LeaveRequest{
			ID:          "lr_test_5d",
			SchoolID:    "sch_triedu_01",
			ClassID:     "cls_mid_8a",
			StudentID:   studentID,
			StudentName: "学生0",
			ParentID:    "usr_parent_01",
			LeaveType:   "sick",
			StartDate:   dates[0],
			EndDate:     dates[len(dates)-1],
			Reason:      "发烧休息",
		}
		seedLeaveRequestRow(t, ctx, pool, lr)

		tracer.Reset()
		syncedDays, overwrittenPresentDays, err := attRepo.ReviewLeaveRequestTx(
			ctx, lr, reviewer, "approved", "注意休息", dates, slotsByDate, now,
		)
		if err != nil {
			t.Fatalf("ReviewLeaveRequestTx(5 days) failed: %v", err)
		}
		// BEGIN + UPDATE leave_requests + SELECT COUNT(DISTINCT) UNNEST + INSERT attendance_records UNNEST + INSERT home_school_messages + COMMIT = 6 (4 business SQL queries)
		if got := tracer.Count(); got != 6 {
			t.Fatalf("expected 6 traced queries (4 business SQL + BEGIN/COMMIT) for 5-day approval, got %d", got)
		}
		if syncedDays != 5 {
			t.Fatalf("expected syncedDays=5, got %d", syncedDays)
		}
		if overwrittenPresentDays != 2 {
			t.Fatalf("expected overwrittenPresentDays=2, got %d", overwrittenPresentDays)
		}

		// Verify leave_requests updated
		var lrStatus, lrNote string
		if err := pool.QueryRow(ctx, `SELECT status, review_note FROM leave_requests WHERE id = $1`, lr.ID).Scan(&lrStatus, &lrNote); err != nil {
			t.Fatalf("query leave_requests: %v", err)
		}
		if lrStatus != "approved" || lrNote != "注意休息" {
			t.Fatalf("unexpected leave_request state: status=%q note=%q", lrStatus, lrNote)
		}

		// Verify 4*8 + 1 = 33 synced attendance records are all 'excused' with sick leave note
		var excusedCnt int
		if err := pool.QueryRow(ctx, `
			SELECT COUNT(*)
			FROM attendance_records
			WHERE class_id = 'cls_mid_8a'
			  AND student_user_id = $1
			  AND status = 'excused'
			  AND note_zh = '病假审批自动回写'
			  AND note_en = 'Auto-synced from approved sick leave'
		`, studentID).Scan(&excusedCnt); err != nil {
			t.Fatalf("count excused rows: %v", err)
		}
		if excusedCnt != 33 {
			t.Fatalf("expected 33 excused attendance rows, got %d", excusedCnt)
		}

		// Verify existing non-empty period_label was preserved when incoming label was empty
		var keptLabel string
		if err := pool.QueryRow(ctx, `
			SELECT period_label FROM attendance_records
			WHERE class_id = 'cls_mid_8a' AND student_user_id = $1 AND record_date = $2 AND timetable_slot_id = 'slot_p01'
		`, studentID, dates[0]).Scan(&keptLabel); err != nil {
			t.Fatalf("query preserved period_label: %v", err)
		}
		if keptLabel != "保留原节次名" {
			t.Fatalf("expected existing period_label '保留原节次名' to be preserved, got %q", keptLabel)
		}

		// Verify unmatched slot remained 'present'
		var unmatchedStatus string
		if err := pool.QueryRow(ctx, `
			SELECT status FROM attendance_records
			WHERE class_id = 'cls_mid_8a' AND student_user_id = $1 AND record_date = $2 AND timetable_slot_id = 'slot_unmatched'
		`, studentID, dates[2]).Scan(&unmatchedStatus); err != nil {
			t.Fatalf("query unmatched slot: %v", err)
		}
		if unmatchedStatus != "present" {
			t.Fatalf("expected unmatched slot to stay 'present', got %q", unmatchedStatus)
		}

		// Verify home_school_messages content
		var msgSubject, msgBody string
		if err := pool.QueryRow(ctx, `
			SELECT subject, body FROM home_school_messages
			WHERE student_user_id = $1 AND recipient_user_id = 'usr_parent_01'
			ORDER BY created_at DESC LIMIT 1
		`, studentID).Scan(&msgSubject, &msgBody); err != nil {
			t.Fatalf("query home_school_messages: %v", err)
		}
		if msgSubject != "请假审批结果 / Leave Request Approved" {
			t.Fatalf("unexpected message subject: %q", msgSubject)
		}
		wantBody := "学生0（2026-06-01 至 2026-06-05）的请假申请已批准。 已自动同步 5 天考勤为「已请假」。 审批备注：注意休息"
		if msgBody != wantBody {
			t.Fatalf("unexpected message body:\ngot:  %q\nwant: %q", msgBody, wantBody)
		}
	})

	// Case 2: 30-day personal leave approval (10 slots/day = 300 rows) -> still strictly 4 business SQL queries!
	t.Run("30_days_approved_constant_4_sql_queries", func(t *testing.T) {
		dates := makeLeaveDateRange("2026-07-01", 30)
		slotsByDate := makeSlotsByDate(dates, 10)
		studentID := studentIDs[1]

		// Seed 3 present days (day 0 with 3 present slots, day 15 with 1 present slot, day 29 with 2 present slots)
		if _, err := pool.Exec(ctx, `
			INSERT INTO attendance_records (id, class_id, student_user_id, recorded_by, record_date, timetable_slot_id, period_label, status, note_zh, note_en)
			VALUES
			  ('att_30d_0a', 'cls_mid_8a', $1, 'usr_teacher_01', $2, 'slot_p01', '第1节', 'present', '', ''),
			  ('att_30d_0b', 'cls_mid_8a', $1, 'usr_teacher_01', $2, 'slot_p02', '第2节', 'present', '', ''),
			  ('att_30d_0c', 'cls_mid_8a', $1, 'usr_teacher_01', $2, 'slot_p03', '第3节', 'present', '', ''),
			  ('att_30d_15', 'cls_mid_8a', $1, 'usr_teacher_01', $3, 'slot_p05', '第5节', 'present', '', ''),
			  ('att_30d_29a', 'cls_mid_8a', $1, 'usr_teacher_01', $4, 'slot_p09', '第9节', 'present', '', ''),
			  ('att_30d_29b', 'cls_mid_8a', $1, 'usr_teacher_01', $4, 'slot_p10', '第10节', 'present', '', '')
		`, studentID, dates[0], dates[15], dates[29]); err != nil {
			t.Fatalf("seed 30d attendance_records: %v", err)
		}

		lr := &LeaveRequest{
			ID:          "lr_test_30d",
			SchoolID:    "sch_triedu_01",
			ClassID:     "cls_mid_8a",
			StudentID:   studentID,
			StudentName: "学生1",
			ParentID:    "usr_parent_01",
			LeaveType:   "personal",
			StartDate:   dates[0],
			EndDate:     dates[len(dates)-1],
			Reason:      "家庭事假",
		}
		seedLeaveRequestRow(t, ctx, pool, lr)

		tracer.Reset()
		syncedDays, overwrittenPresentDays, err := attRepo.ReviewLeaveRequestTx(
			ctx, lr, reviewer, "approved", "", dates, slotsByDate, now,
		)
		if err != nil {
			t.Fatalf("ReviewLeaveRequestTx(30 days) failed: %v", err)
		}
		// Still strictly 6 traced queries (4 business SQL + BEGIN/COMMIT) instead of 602!
		if got := tracer.Count(); got != 6 {
			t.Fatalf("expected 6 traced queries (4 business SQL + BEGIN/COMMIT) for 30-day approval, got %d", got)
		}
		if syncedDays != 30 {
			t.Fatalf("expected syncedDays=30, got %d", syncedDays)
		}
		if overwrittenPresentDays != 3 {
			t.Fatalf("expected overwrittenPresentDays=3, got %d", overwrittenPresentDays)
		}

		var excusedCnt int
		if err := pool.QueryRow(ctx, `
			SELECT COUNT(*)
			FROM attendance_records
			WHERE class_id = 'cls_mid_8a'
			  AND student_user_id = $1
			  AND status = 'excused'
			  AND note_zh = '事假审批自动回写'
			  AND note_en = 'Auto-synced from approved personal leave'
		`, studentID).Scan(&excusedCnt); err != nil {
			t.Fatalf("count 30d excused rows: %v", err)
		}
		if excusedCnt != 300 {
			t.Fatalf("expected 300 excused attendance rows, got %d", excusedCnt)
		}
	})

	// Case 3: Rejected decision and approved with empty syncDates -> strictly 2 business SQL queries (4 with BEGIN/COMMIT)
	t.Run("rejected_and_empty_syncDates_constant_2_sql_queries", func(t *testing.T) {
		studentID := studentIDs[2]

		lrReject := &LeaveRequest{
			ID:          "lr_test_reject",
			SchoolID:    "sch_triedu_01",
			ClassID:     "cls_mid_8a",
			StudentID:   studentID,
			StudentName: "学生2",
			ParentID:    "usr_parent_01",
			LeaveType:   "personal",
			StartDate:   "2026-08-01",
			EndDate:     "2026-08-03",
			Reason:      "外出",
		}
		seedLeaveRequestRow(t, ctx, pool, lrReject)

		tracer.Reset()
		syncedDays, overwrittenPresentDays, err := attRepo.ReviewLeaveRequestTx(
			ctx, lrReject, reviewer, "rejected", "期末考试周不予请假",
			[]string{"2026-08-01", "2026-08-02"}, nil, now,
		)
		if err != nil {
			t.Fatalf("ReviewLeaveRequestTx(rejected) failed: %v", err)
		}
		// BEGIN + UPDATE leave_requests + INSERT home_school_messages + COMMIT = 4 (2 business SQL queries)
		if got := tracer.Count(); got != 4 {
			t.Fatalf("expected 4 traced queries (2 business SQL + BEGIN/COMMIT) for rejection, got %d", got)
		}
		if syncedDays != 0 || overwrittenPresentDays != 0 {
			t.Fatalf("expected (0, 0) for rejection, got (%d, %d)", syncedDays, overwrittenPresentDays)
		}

		lrEmpty := &LeaveRequest{
			ID:          "lr_test_empty_dates",
			SchoolID:    "sch_triedu_01",
			ClassID:     "cls_mid_8a",
			StudentID:   studentID,
			StudentName: "学生2",
			ParentID:    "usr_parent_01",
			LeaveType:   "sick",
			StartDate:   "2026-08-05",
			EndDate:     "2026-08-05",
			Reason:      "体检",
		}
		seedLeaveRequestRow(t, ctx, pool, lrEmpty)

		tracer.Reset()
		syncedDays, overwrittenPresentDays, err = attRepo.ReviewLeaveRequestTx(
			ctx, lrEmpty, reviewer, "approved", "", nil, nil, now,
		)
		if err != nil {
			t.Fatalf("ReviewLeaveRequestTx(empty syncDates) failed: %v", err)
		}
		if got := tracer.Count(); got != 4 {
			t.Fatalf("expected 4 traced queries (2 business SQL + BEGIN/COMMIT) for empty syncDates, got %d", got)
		}
		if syncedDays != 0 || overwrittenPresentDays != 0 {
			t.Fatalf("expected (0, 0) for empty syncDates, got (%d, %d)", syncedDays, overwrittenPresentDays)
		}

		var attCnt int
		if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM attendance_records WHERE student_user_id = $1`, studentID).Scan(&attCnt); err != nil {
			t.Fatalf("count attendance_records for student2: %v", err)
		}
		if attCnt != 0 {
			t.Fatalf("expected 0 attendance_records written for rejected/empty cases, got %d", attCnt)
		}
	})
}

func BenchmarkBuildLeaveAttendanceSyncRows_30Days10Slots(b *testing.B) {
	dates := makeLeaveDateRange("2026-09-01", 30)
	slotsByDate := makeSlotsByDate(dates, 10)

	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		rows := buildLeaveAttendanceSyncRows(dates, slotsByDate)
		if len(rows.ids) != 300 {
			b.Fatalf("expected 300 rows, got %d", len(rows.ids))
		}
	}
}

func BenchmarkReviewLeaveRequestTx_30Days10Slots(b *testing.B) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		b.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 benchmark")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		b.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("bench_leave_review_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		b.Fatalf("create schema %s: %v", schemaName, err)
	}
	defer func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	}()

	poolCfg, err := pgxpool.ParseConfig(testDSN)
	if err != nil {
		b.Fatalf("ParseConfig failed: %v", err)
	}
	poolCfg.MaxConns = 4
	poolCfg.MinConns = 1
	if poolCfg.ConnConfig.RuntimeParams == nil {
		poolCfg.ConnConfig.RuntimeParams = make(map[string]string)
	}
	poolCfg.ConnConfig.RuntimeParams["search_path"] = fmt.Sprintf(`"%s", public`, schemaName)

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		b.Fatalf("pgxpool.NewWithConfig failed: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		b.Fatalf("RunMigrations failed: %v", err)
	}

	const studentID = "usr_bench_leave_stu_01"
	if _, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		VALUES ($1, 'sch_triedu_01', 'bench.leave@test.edu', '基准学生', 'Bench Student', 'student', 'active')
		ON CONFLICT DO NOTHING
	`, studentID); err != nil {
		b.Fatalf("seed bench student: %v", err)
	}

	dates := makeLeaveDateRange("2026-10-01", 30)
	slotsByDate := makeSlotsByDate(dates, 10)
	lr := &LeaveRequest{
		ID:          "lr_bench_30d",
		SchoolID:    "sch_triedu_01",
		ClassID:     "cls_mid_8a",
		StudentID:   studentID,
		StudentName: "基准学生",
		ParentID:    "usr_parent_01",
		LeaveType:   "sick",
		StartDate:   dates[0],
		EndDate:     dates[len(dates)-1],
		Reason:      "基准测试",
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO leave_requests (
			id, school_id, class_id, student_id, parent_id,
			leave_type, start_date, end_date, reason, status
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending')
	`, lr.ID, lr.SchoolID, lr.ClassID, lr.StudentID, lr.ParentID, lr.LeaveType, lr.StartDate, lr.EndDate, lr.Reason); err != nil {
		b.Fatalf("seed bench leave_request: %v", err)
	}

	attRepo := NewAttendanceRepository(pool)
	reviewer := &auth.AuthUser{
		ID:            "usr_teacher_01",
		DisplayName:   "张老师",
		DisplayNameEn: "Teacher Zhang",
	}
	now := time.Now().UTC()

	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		if _, _, err := attRepo.ReviewLeaveRequestTx(ctx, lr, reviewer, "approved", "OK", dates, slotsByDate, now); err != nil {
			b.Fatalf("ReviewLeaveRequestTx benchmark failed: %v", err)
		}
	}
	b.StopTimer()
}
