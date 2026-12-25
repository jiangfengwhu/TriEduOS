package repository

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

type queryCounterTracer struct {
	count atomic.Int64
}

func (t *queryCounterTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	t.count.Add(1)
	return ctx
}

func (t *queryCounterTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {}

func (t *queryCounterTracer) Reset() {
	t.count.Store(0)
}

func (t *queryCounterTracer) Count() int64 {
	return t.count.Load()
}

func openTracedTestPool(t *testing.T) (*pgxpool.Pool, *queryCounterTracer) {
	t.Helper()
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 bulk SQL tests")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	t.Cleanup(func() { adminPool.Close() })

	schemaName := fmt.Sprintf("test_repo_bulk_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	tracer := &queryCounterTracer{}
	poolCfg, err := pgxpool.ParseConfig(testDSN)
	if err != nil {
		t.Fatalf("ParseConfig failed: %v", err)
	}
	poolCfg.MaxConns = 6
	poolCfg.MinConns = 1
	poolCfg.ConnConfig.Tracer = tracer
	if poolCfg.ConnConfig.RuntimeParams == nil {
		poolCfg.ConnConfig.RuntimeParams = make(map[string]string)
	}
	poolCfg.ConnConfig.RuntimeParams["search_path"] = fmt.Sprintf(`"%s", public`, schemaName)

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		t.Fatalf("pgxpool.NewWithConfig failed: %v", err)
	}
	t.Cleanup(func() { pool.Close() })

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	tracer.Reset()
	return pool, tracer
}

func seedExtraStudents(t *testing.T, ctx context.Context, pool *pgxpool.Pool, prefix string, count int) []string {
	t.Helper()
	ids := make([]string, count)
	emails := make([]string, count)
	namesZh := make([]string, count)
	namesEn := make([]string, count)
	rpIDs := make([]string, count)
	for i := 0; i < count; i++ {
		id := fmt.Sprintf("%s_%03d", prefix, i)
		ids[i] = id
		emails[i] = fmt.Sprintf("%s@test.edu", id)
		namesZh[i] = fmt.Sprintf("学生%d", i)
		namesEn[i] = fmt.Sprintf("Student %d", i)
		rpIDs[i] = fmt.Sprintf("rp_%s", id)
	}
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		 SELECT id, 'sch_triedu_01', email, name_zh, name_en, 'student', 'active'
		 FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[]) AS t(id, email, name_zh, name_en)
		 ON CONFLICT DO NOTHING`,
		ids, emails, namesZh, namesEn,
	); err != nil {
		t.Fatalf("seed users (%s): %v", prefix, err)
	}
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO role_profiles (id, user_id, role, class_id)
		 SELECT rp_id, uid, 'student', NULL
		 FROM UNNEST($1::text[], $2::text[]) AS t(rp_id, uid)
		 ON CONFLICT DO NOTHING`,
		rpIDs, ids,
	); err != nil {
		t.Fatalf("seed role_profiles (%s): %v", prefix, err)
	}
	return ids
}

func TestDispatchNotifications_BatchAndPreferenceFilter(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx := context.Background()

	// Seed 520 students to test 500-row chunking and preference filtering
	studentIDs := seedExtraStudents(t, ctx, pool, "usr_ntf_stu", 520)

	// Disable attendance alerts for the first 10 students
	for i := 0; i < 10; i++ {
		_, err := pool.Exec(
			ctx,
			`INSERT INTO notification_preferences (user_id, enable_attendance_alerts)
			 VALUES ($1, 0)
			 ON CONFLICT (user_id) DO UPDATE SET enable_attendance_alerts = 0`,
			studentIDs[i],
		)
		if err != nil {
			t.Fatalf("seed preference: %v", err)
		}
	}

	items := make([]NotificationInput, 0, 532)
	// 2 invalid items that should be skipped in memory
	items = append(items, NotificationInput{SchoolID: "sch_triedu_01", UserID: "", Title: "no user"})
	items = append(items, NotificationInput{SchoolID: "sch_triedu_01", UserID: studentIDs[0], Title: ""})
	// 520 attendance items (with empty Severity & TargetView to verify default population)
	for _, sid := range studentIDs {
		items = append(items, NotificationInput{
			SchoolID: "sch_triedu_01",
			UserID:   sid,
			Role:     "student",
			Category: "attendance",
			Title:    "考勤提醒",
			Body:     "迟到一次",
		})
	}
	// 10 announcement items for the disabled users (should NOT be filtered by attendance preference)
	for i := 0; i < 10; i++ {
		items = append(items, NotificationInput{
			SchoolID: "sch_triedu_01",
			UserID:   studentIDs[i],
			Role:     "student",
			Category: "announcement",
			Title:    "学校公告",
			Body:     "通知正文",
		})
	}

	tracer.Reset()
	DispatchNotifications(ctx, pool, items)
	queries := tracer.Count()

	// Expect 1 preference lookup + 2 UNNEST insert chunks (500 + 20) = 3 queries total
	if queries > 4 {
		t.Fatalf("expected <= 4 SQL queries for 530 notifications (1 pref + 2 chunks), got %d", queries)
	}

	var attCount, annCount, defaultFilledCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id LIKE 'usr_ntf_stu_%' AND category = 'attendance'`).Scan(&attCount); err != nil {
		t.Fatalf("count attendance notifications: %v", err)
	}
	if attCount != 510 {
		t.Fatalf("expected 510 attendance notifications (520 - 10 disabled), got %d", attCount)
	}
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id LIKE 'usr_ntf_stu_%' AND category = 'announcement'`).Scan(&annCount); err != nil {
		t.Fatalf("count announcement notifications: %v", err)
	}
	if annCount != 10 {
		t.Fatalf("expected 10 announcement notifications, got %d", annCount)
	}
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id LIKE 'usr_ntf_stu_%' AND severity = 'info' AND target_view = 'overview'`).Scan(&defaultFilledCount); err != nil {
		t.Fatalf("count default-filled notifications: %v", err)
	}
	if defaultFilledCount != 520 {
		t.Fatalf("expected 520 notifications with default severity='info' and target_view='overview', got %d", defaultFilledCount)
	}
}

func TestBulkUpsertAttendance_DedupeAndQueryCount(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx := context.Background()

	attRepo := NewAttendanceRepository(pool)
	classRepo := NewClassRepository(pool)

	studentIDs := seedExtraStudents(t, ctx, pool, "usr_att_stu", 20)
	if err := classRepo.BatchEnrollStudents(ctx, "cls_mid_8a", studentIDs); err != nil {
		t.Fatalf("BatchEnrollStudents: %v", err)
	}

	// Build 22 rows with duplicate entries for studentIDs[0] and studentIDs[1]
	entries := make([]AttendanceUpsertRow, 0, 22)
	for i, sid := range studentIDs {
		entries = append(entries, AttendanceUpsertRow{
			ID:            fmt.Sprintf("att_test_%03d", i),
			StudentUserID: sid,
			Status:        "present",
			NoteZh:        "正常",
			NoteEn:        "Present",
		})
	}
	// Duplicate studentIDs[0] -> overwrite to absent
	entries = append(entries, AttendanceUpsertRow{
		ID:            "att_test_dup_0",
		StudentUserID: studentIDs[0],
		Status:        "absent",
		NoteZh:        "缺勤覆盖",
		NoteEn:        "Absent override",
	})
	// Duplicate studentIDs[1] -> overwrite to late
	entries = append(entries, AttendanceUpsertRow{
		ID:            "att_test_dup_1",
		StudentUserID: studentIDs[1],
		Status:        "late",
		NoteZh:        "迟到覆盖",
		NoteEn:        "Late override",
	})

	tracer.Reset()
	if err := attRepo.BulkUpsertAttendance(ctx, "cls_mid_8a", "usr_teacher_01", "2026-12-20", entries); err != nil {
		t.Fatalf("BulkUpsertAttendance failed: %v", err)
	}
	if got := tracer.Count(); got != 1 {
		t.Fatalf("expected exactly 1 SQL query for BulkUpsertAttendance(20 students), got %d", got)
	}

	var status0, status1 string
	if err := pool.QueryRow(ctx, `SELECT status FROM attendance_records WHERE class_id='cls_mid_8a' AND student_user_id=$1 AND record_date='2026-12-20'`, studentIDs[0]).Scan(&status0); err != nil {
		t.Fatalf("query status0: %v", err)
	}
	if status0 != "absent" {
		t.Fatalf("expected last-write-wins status0=absent, got %q", status0)
	}
	if err := pool.QueryRow(ctx, `SELECT status FROM attendance_records WHERE class_id='cls_mid_8a' AND student_user_id=$1 AND record_date='2026-12-20'`, studentIDs[1]).Scan(&status1); err != nil {
		t.Fatalf("query status1: %v", err)
	}
	if status1 != "late" {
		t.Fatalf("expected last-write-wins status1=late, got %q", status1)
	}

	// Verify ListLinkedParentIDsByStudents executes 1 query
	_, err := pool.Exec(ctx, `
		INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary)
		VALUES ('psl_bulk_1', 'usr_parent_01', $1, 'father', 0),
		       ('psl_bulk_2', 'usr_parent_01', $2, 'father', 0)
		ON CONFLICT DO NOTHING
	`, studentIDs[0], studentIDs[1])
	if err != nil {
		t.Fatalf("seed parent links: %v", err)
	}

	tracer.Reset()
	parentsMap, err := attRepo.ListLinkedParentIDsByStudents(ctx, []string{studentIDs[0], studentIDs[1], studentIDs[2], studentIDs[0]})
	if err != nil {
		t.Fatalf("ListLinkedParentIDsByStudents failed: %v", err)
	}
	if got := tracer.Count(); got != 1 {
		t.Fatalf("expected exactly 1 SQL query for ListLinkedParentIDsByStudents, got %d", got)
	}
	if len(parentsMap[studentIDs[0]]) != 1 || len(parentsMap[studentIDs[1]]) != 1 || len(parentsMap[studentIDs[2]]) != 0 {
		t.Fatalf("unexpected parentsMap: %+v", parentsMap)
	}

	// Verify BulkInsertHomeSchoolMessages executes 1 query and returns exact count
	now := time.Now().UTC()
	msgs := []HomeSchoolMessageInsert{
		{
			SchoolID: "sch_triedu_01", ClassID: "cls_mid_8a", SenderUserID: "usr_teacher_01",
			RecipientUserID: "usr_parent_01", StudentUserID: studentIDs[0],
			Subject: "Alert 1", Body: "Body 1", CreatedAt: now,
		},
		{
			SchoolID: "sch_triedu_01", ClassID: "cls_mid_8a", SenderUserID: "usr_teacher_01",
			RecipientUserID: "usr_parent_01", StudentUserID: studentIDs[1],
			Subject: "Alert 2", Body: "Body 2", CreatedAt: now,
		},
	}
	tracer.Reset()
	inserted, err := attRepo.BulkInsertHomeSchoolMessages(ctx, msgs)
	if err != nil {
		t.Fatalf("BulkInsertHomeSchoolMessages failed: %v", err)
	}
	if inserted != 2 {
		t.Fatalf("expected 2 inserted messages, got %d", inserted)
	}
	if got := tracer.Count(); got != 1 {
		t.Fatalf("expected exactly 1 SQL query for BulkInsertHomeSchoolMessages, got %d", got)
	}
}

func TestBatchEnrollStudents_SetBasedAndQueryCount(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx := context.Background()

	classRepo := NewClassRepository(pool)
	studentIDs := seedExtraStudents(t, ctx, pool, "usr_enr_stu", 25)

	// Give studentIDs[0] an existing class_id in role_profiles to verify COALESCE preserves it
	if _, err := pool.Exec(ctx, `UPDATE role_profiles SET class_id = 'cls_elem_5a' WHERE user_id = $1`, studentIDs[0]); err != nil {
		t.Fatalf("set existing class_id: %v", err)
	}
	// Pre-enroll studentIDs[1] to verify ON CONFLICT DO NOTHING
	if _, err := pool.Exec(ctx, `INSERT INTO class_enrollments (id, class_id, student_user_id, enrolled_via_code) VALUES ('enr_pre_1', 'cls_mid_8a', $1, 'INVITE')`, studentIDs[1]); err != nil {
		t.Fatalf("pre-enroll: %v", err)
	}

	tracer.Reset()
	if err := classRepo.BatchEnrollStudents(ctx, "cls_mid_8a", studentIDs); err != nil {
		t.Fatalf("BatchEnrollStudents failed: %v", err)
	}
	// BEGIN + INSERT UNNEST + UPDATE ANY + COMMIT = 4
	if got := tracer.Count(); got > 4 {
		t.Fatalf("expected <= 4 SQL statements for BatchEnrollStudents(25), got %d", got)
	}

	var enrolledCnt int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM class_enrollments WHERE class_id = 'cls_mid_8a' AND student_user_id = ANY($1)`, studentIDs).Scan(&enrolledCnt); err != nil {
		t.Fatalf("count enrolled: %v", err)
	}
	if enrolledCnt != 25 {
		t.Fatalf("expected 25 enrolled students, got %d", enrolledCnt)
	}

	var cls0, cls2 string
	if err := pool.QueryRow(ctx, `SELECT class_id FROM role_profiles WHERE user_id = $1`, studentIDs[0]).Scan(&cls0); err != nil {
		t.Fatalf("query cls0: %v", err)
	}
	if cls0 != "cls_elem_5a" {
		t.Fatalf("expected existing role_profiles.class_id to be preserved as cls_elem_5a, got %q", cls0)
	}
	if err := pool.QueryRow(ctx, `SELECT class_id FROM role_profiles WHERE user_id = $1`, studentIDs[2]).Scan(&cls2); err != nil {
		t.Fatalf("query cls2: %v", err)
	}
	if cls2 != "cls_mid_8a" {
		t.Fatalf("expected null role_profiles.class_id to be filled as cls_mid_8a, got %q", cls2)
	}
}

func TestBulkReplaceAndInsert_SetBasedAndQueryCount(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx := context.Background()

	ttRepo := NewTimetableRepository(pool)
	now := time.Now().UTC()

	slots := make([]TimetableSlotInsert, 0, 30)
	days := []string{"Mon", "Tue", "Wed", "Thu", "Fri"}
	for i := 0; i < 30; i++ {
		cls := "cls_mid_8a"
		if i >= 15 {
			cls = "cls_elem_5a"
		}
		slots = append(slots, TimetableSlotInsert{
			ClassID:       cls,
			TeacherUserID: "usr_teacher_01",
			DayOfWeek:     days[i%len(days)],
			PeriodLabel:   fmt.Sprintf("第%d节", (i%6)+1),
			StartTime:     "08:00",
			EndTime:       "08:45",
			Subject:       "数学",
			Room:          "A201",
			Note:          "",
		})
	}

	tracer.Reset()
	ids, err := ttRepo.BulkReplaceAndInsert(ctx, "sch_triedu_01", []string{"cls_mid_8a", "cls_elem_5a"}, slots, now)
	if err != nil {
		t.Fatalf("BulkReplaceAndInsert failed: %v", err)
	}
	if len(ids) != 30 {
		t.Fatalf("expected 30 inserted IDs, got %d", len(ids))
	}
	// BEGIN + DELETE ANY + INSERT UNNEST + COMMIT = 4
	if got := tracer.Count(); got > 4 {
		t.Fatalf("expected <= 4 SQL statements for BulkReplaceAndInsert(2 classes, 30 slots), got %d", got)
	}

	// Empty replaceClassIDs + empty slots should execute 0 SQL queries
	tracer.Reset()
	emptyIDs, err := ttRepo.BulkReplaceAndInsert(ctx, "sch_triedu_01", nil, nil, now)
	if err != nil || len(emptyIDs) != 0 {
		t.Fatalf("expected empty result for empty input, got len=%d err=%v", len(emptyIDs), err)
	}
	if got := tracer.Count(); got != 0 {
		t.Fatalf("expected 0 SQL queries for empty BulkReplaceAndInsert, got %d", got)
	}
}

func TestListLinkedChildren_SingleQueryAndEquivalence(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx := context.Background()

	authRepo := NewAuthRepository(pool)

	// 1. Parent with 0 children -> 1 query
	_, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		VALUES ('usr_parent_zero', 'sch_triedu_01', 'pzero@test.edu', '零子女家长', 'Zero Parent', 'parent', 'active')
	`)
	if err != nil {
		t.Fatalf("seed zero-child parent: %v", err)
	}
	tracer.Reset()
	zeroChildren, err := authRepo.ListLinkedChildren(ctx, "usr_parent_zero")
	if err != nil {
		t.Fatalf("ListLinkedChildren(0) failed: %v", err)
	}
	if len(zeroChildren) != 0 {
		t.Fatalf("expected 0 children, got %d", len(zeroChildren))
	}
	if got := tracer.Count(); got != 1 {
		t.Fatalf("expected exactly 1 SQL query for ListLinkedChildren(0), got %d", got)
	}

	// 2. Parent with 3 children (including 1 with no submissions & no attendance) -> still exactly 1 query
	extraChildren := seedExtraStudents(t, ctx, pool, "usr_child_multi", 3)
	// Child 0: primary, 2 submissions (scores 80 & 91 -> avg 85.5 -> rounds to 86, completed=2), 3 attendance (2 present, 1 late -> 66.7%)
	// Child 1: 1 submitted (no score -> avg 0, completed=1), 0 attendance (-> 100.0%)
	// Child 2: 0 submissions, 0 attendance (-> avg 0, completed=0, 100.0%)
	_, err = pool.Exec(ctx, `
		INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary, created_at)
		VALUES
		  ('psl_m0', 'usr_parent_zero', $1, 'mother', 1, NOW() - INTERVAL '3 minutes'),
		  ('psl_m1', 'usr_parent_zero', $2, 'mother', 0, NOW() - INTERVAL '2 minutes'),
		  ('psl_m2', 'usr_parent_zero', $3, 'mother', 0, NOW() - INTERVAL '1 minute')
	`, extraChildren[0], extraChildren[1], extraChildren[2])
	if err != nil {
		t.Fatalf("link 3 children: %v", err)
	}

	// Seed 2 assignments for submissions
	_, err = pool.Exec(ctx, `
		INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, due_at, max_score, status)
		VALUES
		  ('asg_lc_1', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '测验1', 'Quiz 1', NOW() + INTERVAL '1 day', 100, 'published'),
		  ('asg_lc_2', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '测验2', 'Quiz 2', NOW() + INTERVAL '2 days', 100, 'published')
		ON CONFLICT DO NOTHING
	`)
	if err != nil {
		t.Fatalf("seed assignments: %v", err)
	}
	_, err = pool.Exec(ctx, `
		INSERT INTO submissions (id, assignment_id, student_user_id, score, status)
		VALUES
		  ('sub_lc_0a', 'asg_lc_1', $1, 80, 'graded'),
		  ('sub_lc_0b', 'asg_lc_2', $1, 91, 'graded'),
		  ('sub_lc_1a', 'asg_lc_1', $2, NULL, 'submitted')
	`, extraChildren[0], extraChildren[1])
	if err != nil {
		t.Fatalf("seed submissions: %v", err)
	}
	_, err = pool.Exec(ctx, `
		INSERT INTO attendance_records (id, class_id, student_user_id, recorded_by, record_date, status)
		VALUES
		  ('att_lc_1', 'cls_mid_8a', $1, 'usr_teacher_01', '2026-12-01', 'present'),
		  ('att_lc_2', 'cls_mid_8a', $1, 'usr_teacher_01', '2026-12-02', 'present'),
		  ('att_lc_3', 'cls_mid_8a', $1, 'usr_teacher_01', '2026-12-03', 'late')
	`, extraChildren[0])
	if err != nil {
		t.Fatalf("seed attendance: %v", err)
	}

	tracer.Reset()
	children, err := authRepo.ListLinkedChildren(ctx, "usr_parent_zero")
	if err != nil {
		t.Fatalf("ListLinkedChildren(3) failed: %v", err)
	}
	if got := tracer.Count(); got != 1 {
		t.Fatalf("expected strictly 1 SQL query for ListLinkedChildren(3 children), got %d", got)
	}
	if len(children) != 3 {
		t.Fatalf("expected 3 children, got %d", len(children))
	}

	// Verify child 0
	if children[0].StudentID != extraChildren[0] || children[0].AverageScore != 86 || children[0].CompletedAssignments != 2 || children[0].TotalAssignments != 2 || children[0].AttendanceRate != 66.7 {
		t.Fatalf("unexpected child[0] stats: %+v", children[0])
	}
	// Verify child 1
	if children[1].StudentID != extraChildren[1] || children[1].AverageScore != 0 || children[1].CompletedAssignments != 1 || children[1].TotalAssignments != 1 || children[1].AttendanceRate != 100.0 {
		t.Fatalf("unexpected child[1] stats: %+v", children[1])
	}
	// Verify child 2
	if children[2].StudentID != extraChildren[2] || children[2].AverageScore != 0 || children[2].CompletedAssignments != 0 || children[2].TotalAssignments != 0 || children[2].AttendanceRate != 100.0 {
		t.Fatalf("unexpected child[2] stats: %+v", children[2])
	}
}
