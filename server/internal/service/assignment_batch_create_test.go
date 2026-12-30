package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type sqlCountTracer struct {
	mu      sync.Mutex
	enabled bool
	queries []string
}

func (tr *sqlCountTracer) Reset(enable bool) {
	tr.mu.Lock()
	tr.enabled = enable
	tr.queries = tr.queries[:0]
	tr.mu.Unlock()
}

func (tr *sqlCountTracer) Snapshot() []string {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	out := make([]string, len(tr.queries))
	copy(out, tr.queries)
	return out
}

func (tr *sqlCountTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	tr.mu.Lock()
	if tr.enabled {
		tr.queries = append(tr.queries, strings.TrimSpace(data.SQL))
	}
	tr.mu.Unlock()
	return ctx
}

func (tr *sqlCountTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {}

func setupBatchAssignmentTestPool(tb testing.TB) (*pgxpool.Pool, *sqlCountTracer, context.Context) {
	tb.Helper()
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		tb.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	tb.Cleanup(cancel)

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		tb.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	tb.Cleanup(adminPool.Close)

	schemaName := fmt.Sprintf("test_batch_asg_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		tb.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	tb.Cleanup(func() {
		cctx, ccancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer ccancel()
		_, _ = adminPool.Exec(cctx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	cfg, err := pgxpool.ParseConfig(testDSN)
	if err != nil {
		tb.Fatalf("pgxpool.ParseConfig failed: %v", err)
	}
	cfg.MaxConns = 4
	cfg.MinConns = 1
	if cfg.ConnConfig.RuntimeParams == nil {
		cfg.ConnConfig.RuntimeParams = make(map[string]string)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = fmt.Sprintf(`"%s", public`, schemaName)

	tracer := &sqlCountTracer{}
	cfg.ConnConfig.Tracer = tracer

	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		tb.Fatalf("pgxpool.NewWithConfig failed: %v", err)
	}
	tb.Cleanup(pool.Close)

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		tb.Fatalf("RunMigrations failed: %v", err)
	}
	return pool, tracer, ctx
}

func seedBatchTestUser(tb testing.TB, ctx context.Context, pool *pgxpool.Pool, schoolID, userID, role, name string) *auth.AuthUser {
	tb.Helper()
	email := userID + "@batch.test"
	_, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, role, email, display_name, display_name_en, status, created_at)
		VALUES ($1, $2, $3, $4, $5, $5, 'active', NOW())
		ON CONFLICT (id) DO NOTHING
	`, userID, schoolID, role, email, name)
	if err != nil {
		tb.Fatalf("seed user %s: %v", userID, err)
	}
	return &auth.AuthUser{
		ID:          userID,
		SchoolID:    schoolID,
		Role:        role,
		Email:       email,
		DisplayName: name,
	}
}

func seedBatchTestClass(tb testing.TB, ctx context.Context, pool *pgxpool.Pool, schoolID, classID, className, subject, stage, homeroomTeacherID string) {
	tb.Helper()
	_, err := pool.Exec(ctx, `
		INSERT INTO grades_classes (id, school_id, class_name, class_name_en, grade_level, stage, subject, academic_year, homeroom_teacher_id, created_at)
		VALUES ($1, $2, $3, $3, 8, $4, $5, '2026-2027', $6, NOW())
		ON CONFLICT (id) DO NOTHING
	`, classID, schoolID, className, stage, subject, homeroomTeacherID)
	if err != nil {
		tb.Fatalf("seed class %s: %v", classID, err)
	}
}

func seedBatchTestCourse(tb testing.TB, ctx context.Context, pool *pgxpool.Pool, schoolID, courseID, classID, teacherID, name, stage string) {
	tb.Helper()
	_, err := pool.Exec(ctx, `
		INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $6, $7, NOW())
		ON CONFLICT (id) DO NOTHING
	`, courseID, schoolID, classID, teacherID, "CRS-"+courseID[len(courseID)-4:], name, stage)
	if err != nil {
		tb.Fatalf("seed course %s: %v", courseID, err)
	}
}

func seedBatchTestEnrollment(tb testing.TB, ctx context.Context, pool *pgxpool.Pool, classID, studentID string) {
	tb.Helper()
	_, err := pool.Exec(ctx, `
		INSERT INTO class_enrollments (id, class_id, student_user_id)
		VALUES ($1, $2, $3)
		ON CONFLICT DO NOTHING
	`, auth.NewID("enr", 8), classID, studentID)
	if err != nil {
		tb.Fatalf("seed enrollment (%s, %s): %v", classID, studentID, err)
	}
}

func TestCreateClassAssignment_BatchMultiClass_PGIntegration(t *testing.T) {
	pool, tracer, ctx := setupBatchAssignmentTestPool(t)

	classRepo := repository.NewClassRepository(pool)
	asgRepo := repository.NewAssignmentRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)

	const schoolID = "sch_batch_01"
	_, err := pool.Exec(ctx, `
		INSERT INTO schools (id, code, name, name_en)
		VALUES ($1, 'BATCH01', 'Batch Test School', 'Batch Test School')
		ON CONFLICT (id) DO NOTHING
	`, schoolID)
	if err != nil {
		t.Fatalf("seed school: %v", err)
	}

	teacher := seedBatchTestUser(t, ctx, pool, schoolID, "t_batch_main", "teacher", "张老师")
	otherTeacher := seedBatchTestUser(t, ctx, pool, schoolID, "t_batch_other", "teacher", "李老师")
	subTeacher := seedBatchTestUser(t, ctx, pool, schoolID, "t_batch_sub", "teacher", "代课王老师")

	dueAt := time.Now().UTC().Add(48 * time.Hour).Format(time.RFC3339)

	t.Run("SingleClassAndMultiClassDedupWithMixedCourses", func(t *testing.T) {
		cls1 := "cls_mix_1"
		cls2 := "cls_mix_2"
		cls3 := "cls_mix_3"
		seedBatchTestClass(t, ctx, pool, schoolID, cls1, "八年级1班", "数学", "middle", teacher.ID)
		seedBatchTestClass(t, ctx, pool, schoolID, cls2, "八年级2班", "数学", "middle", teacher.ID)
		seedBatchTestClass(t, ctx, pool, schoolID, cls3, "八年级3班", "物理", "high", teacher.ID)

		// cls1 and cls2 have existing courses; cls3 has none so EnsureCoursesForClasses must create it.
		seedBatchTestCourse(t, ctx, pool, schoolID, "crs_mix_0001", cls1, teacher.ID, "数学", "middle")
		seedBatchTestCourse(t, ctx, pool, schoolID, "crs_mix_0002", cls2, teacher.ID, "数学", "middle")

		// 1. Single class creation
		singlePrimary, singleList, err := asgSvc.CreateClassAssignment(ctx, teacher, cls1, CreateAssignmentInput{
			TitleZh: "单班作业测试",
			DueAt:   dueAt,
			Status:  "draft",
		})
		if err != nil {
			t.Fatalf("single class CreateClassAssignment failed: %v", err)
		}
		if len(singleList) != 1 || singlePrimary["id"] != singleList[0]["id"] || singlePrimary["classId"] != cls1 {
			t.Fatalf("unexpected single class response: primary=%v len=%d", singlePrimary, len(singleList))
		}

		// 2. Multi-class creation with duplicates and whitespace in targetClassIds
		primary, all, err := asgSvc.CreateClassAssignment(ctx, teacher, cls1, CreateAssignmentInput{
			TitleZh:        "多班联合去重作业",
			DescriptionZh:  "请按时完成",
			DueAt:          dueAt,
			Status:         "draft",
			TargetClassIDs: []string{cls1, "  " + cls2 + " ", cls3, cls2, ""},
		})
		if err != nil {
			t.Fatalf("multi class CreateClassAssignment failed: %v", err)
		}
		if len(all) != 3 {
			t.Fatalf("expected 3 deduplicated assignments, got %d", len(all))
		}
		wantClasses := []string{cls1, cls2, cls3}
		for i, wantCID := range wantClasses {
			if all[i]["classId"] != wantCID {
				t.Fatalf("all[%d].classId = %v, want %s", i, all[i]["classId"], wantCID)
			}
		}
		if primary["id"] != all[0]["id"] {
			t.Fatalf("primary.id = %v, want %v", primary["id"], all[0]["id"])
		}
		if all[0]["courseId"] != "crs_mix_0001" || all[1]["courseId"] != "crs_mix_0002" {
			t.Fatalf("expected existing courses reused, got cls1=%v cls2=%v", all[0]["courseId"], all[1]["courseId"])
		}
		if all[2]["courseId"] == "" {
			t.Fatalf("expected default course auto-created for cls3")
		}
		// Verify cls3 auto-created course inherited subject/stage
		var autoName, autoStage string
		if err := pool.QueryRow(ctx, `SELECT name_zh, stage FROM subjects_courses WHERE id = $1`, all[2]["courseId"]).Scan(&autoName, &autoStage); err != nil {
			t.Fatalf("query auto course for cls3: %v", err)
		}
		if autoName != "物理" || autoStage != "high" {
			t.Fatalf("auto course mismatch: name=%q stage=%q, want 物理/high", autoName, autoStage)
		}
	})

	t.Run("PrimaryTargetedStudentsAndSecondaryFullClassNotifications", func(t *testing.T) {
		clsA := "cls_ntf_a"
		clsB := "cls_ntf_b"
		seedBatchTestClass(t, ctx, pool, schoolID, clsA, "九年级1班", "数学", "middle", teacher.ID)
		seedBatchTestClass(t, ctx, pool, schoolID, clsB, "九年级2班", "数学", "middle", teacher.ID)
		seedBatchTestCourse(t, ctx, pool, schoolID, "crs_ntf_0001", clsA, teacher.ID, "数学", "middle")
		seedBatchTestCourse(t, ctx, pool, schoolID, "crs_ntf_0002", clsB, teacher.ID, "数学", "middle")

		stuA1 := seedBatchTestUser(t, ctx, pool, schoolID, "stu_ntf_a1", "student", "甲1")
		stuA2 := seedBatchTestUser(t, ctx, pool, schoolID, "stu_ntf_a2", "student", "甲2")
		stuB1 := seedBatchTestUser(t, ctx, pool, schoolID, "stu_ntf_b1", "student", "乙1")
		stuB2 := seedBatchTestUser(t, ctx, pool, schoolID, "stu_ntf_b2", "student", "乙2")
		seedBatchTestEnrollment(t, ctx, pool, clsA, stuA1.ID)
		seedBatchTestEnrollment(t, ctx, pool, clsA, stuA2.ID)
		seedBatchTestEnrollment(t, ctx, pool, clsB, stuB1.ID)
		seedBatchTestEnrollment(t, ctx, pool, clsB, stuB2.ID)

		_, all, err := asgSvc.CreateClassAssignment(ctx, teacher, clsA, CreateAssignmentInput{
			TitleZh:          "分层定向跨班作业",
			DueAt:            dueAt,
			Status:           "published",
			TargetScope:      "students",
			TargetStudentIDs: []string{stuA1.ID},
			TargetClassIDs:   []string{clsB},
		})
		if err != nil {
			t.Fatalf("CreateClassAssignment targeted multi-class failed: %v", err)
		}
		if len(all) != 2 {
			t.Fatalf("expected 2 assignments, got %d", len(all))
		}
		asgAID := all[0]["id"].(string)
		asgBID := all[1]["id"].(string)

		// Verify primary class keeps targetStudentIds while secondary class has empty targeting.
		primaryTargets, _ := all[0]["targetStudentIds"].([]string)
		secondaryTargets, _ := all[1]["targetStudentIds"].([]string)
		if len(primaryTargets) != 1 || primaryTargets[0] != stuA1.ID {
			t.Fatalf("primary targetStudentIds = %v, want [%s]", all[0]["targetStudentIds"], stuA1.ID)
		}
		if len(secondaryTargets) != 0 {
			t.Fatalf("secondary targetStudentIds = %v, want []", all[1]["targetStudentIds"])
		}

		// Verify notifications table: stuA1 -> asgAID, stuA2 -> none, stuB1 & stuB2 -> asgBID
		rows, err := pool.Query(ctx, `
			SELECT user_id, target_entity_id, title
			FROM notifications
			WHERE target_entity_id IN ($1, $2)
		`, asgAID, asgBID)
		if err != nil {
			t.Fatalf("query notifications: %v", err)
		}
		defer rows.Close()

		gotNotifByUser := map[string]string{}
		for rows.Next() {
			var uid, eid, title string
			if err := rows.Scan(&uid, &eid, &title); err != nil {
				t.Fatalf("scan notification: %v", err)
			}
			if title != "新作业发布：分层定向跨班作业" {
				t.Fatalf("unexpected notification title: %q", title)
			}
			gotNotifByUser[uid] = eid
		}
		if len(gotNotifByUser) != 3 {
			t.Fatalf("expected 3 notifications (stuA1, stuB1, stuB2), got %d: %v", len(gotNotifByUser), gotNotifByUser)
		}
		if gotNotifByUser[stuA1.ID] != asgAID {
			t.Fatalf("stuA1 notification entity = %q, want %q", gotNotifByUser[stuA1.ID], asgAID)
		}
		if _, exists := gotNotifByUser[stuA2.ID]; exists {
			t.Fatalf("stuA2 should NOT receive notification for targeted assignment")
		}
		if gotNotifByUser[stuB1.ID] != asgBID || gotNotifByUser[stuB2.ID] != asgBID {
			t.Fatalf("secondary class students notification mismatch: %v", gotNotifByUser)
		}
	})

	t.Run("UnauthorizedAndSubstituteTeacherFailClosed403", func(t *testing.T) {
		ownedCls := "cls_auth_owned"
		unownedCls := "cls_auth_unowned"
		seedBatchTestClass(t, ctx, pool, schoolID, ownedCls, "权属班", "数学", "middle", teacher.ID)
		seedBatchTestClass(t, ctx, pool, schoolID, unownedCls, "他班", "数学", "middle", otherTeacher.ID)

		// 1. Unowned class in targetClassIds -> 403 FORBIDDEN
		_, _, err := asgSvc.CreateClassAssignment(ctx, teacher, ownedCls, CreateAssignmentInput{
			TitleZh:        "越权测试作业",
			DueAt:          dueAt,
			Status:         "published",
			TargetClassIDs: []string{unownedCls},
		})
		if err == nil {
			t.Fatalf("expected 403 when targetClassIds contains unowned class")
		}
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) || appErr.Status != http.StatusForbidden || appErr.Message != "You do not manage class "+unownedCls {
			t.Fatalf("unexpected error for unowned class: %v", err)
		}

		// 2. Substitute teacher (today's override) must be fail-closed rejected with 403
		todayDate, err := classRepo.GetSchoolTodayDate(ctx, schoolID)
		if err != nil {
			t.Fatalf("GetSchoolTodayDate: %v", err)
		}
		_, err = pool.Exec(ctx, `
			INSERT INTO timetable_date_overrides (
				id, school_id, class_id, base_slot_id, override_date, override_type,
				teacher_user_id, period_label, start_time, end_time, subject, room, reason, created_by
			) VALUES ($1, $2, $3, NULL, $4, 'substitute', $5, '第1节', '08:00', '08:45', '数学', '101', '临时代课', $6)
		`, auth.NewID("tdo", 8), schoolID, ownedCls, todayDate, subTeacher.ID, teacher.ID)
		if err != nil {
			t.Fatalf("seed substitute override: %v", err)
		}

		_, _, err = asgSvc.CreateClassAssignment(ctx, subTeacher, ownedCls, CreateAssignmentInput{
			TitleZh: "代课教师越权作业",
			DueAt:   dueAt,
			Status:  "published",
		})
		if err == nil {
			t.Fatalf("expected 403 for substitute teacher")
		}
		if !errors.As(err, &appErr) || appErr.Status != http.StatusForbidden || appErr.Message != "You do not manage class "+ownedCls {
			t.Fatalf("unexpected error for substitute teacher: %v", err)
		}

		var count int
		if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM assignments WHERE class_id IN ($1, $2)`, ownedCls, unownedCls).Scan(&count); err != nil {
			t.Fatalf("count assignments: %v", err)
		}
		if count != 0 {
			t.Fatalf("expected 0 assignments persisted after 403 rejection, got %d", count)
		}
	})

	t.Run("AtomicRollbackOnMidBatchFailure", func(t *testing.T) {
		clsOK1 := "cls_rb_1"
		clsNoCourse := "cls_rb_2"
		clsFail := "cls_rb_3"
		seedBatchTestClass(t, ctx, pool, schoolID, clsOK1, "回滚班1", "语文", "middle", teacher.ID)
		seedBatchTestClass(t, ctx, pool, schoolID, clsNoCourse, "回滚班2", "英语", "middle", teacher.ID)
		seedBatchTestClass(t, ctx, pool, schoolID, clsFail, "回滚班3", "数学", "middle", teacher.ID)
		seedBatchTestCourse(t, ctx, pool, schoolID, "crs_rb_0001", clsOK1, teacher.ID, "语文", "middle")
		seedBatchTestCourse(t, ctx, pool, schoolID, "crs_rb_0003", clsFail, teacher.ID, "数学", "middle")
		// clsNoCourse deliberately has NO course yet; rollback must undo its auto-created course too!

		stuRB := seedBatchTestUser(t, ctx, pool, schoolID, "stu_rb_1", "student", "回滚学生")
		seedBatchTestEnrollment(t, ctx, pool, clsOK1, stuRB.ID)

		// Install a trigger that aborts insert when class_id = clsFail.
		_, err := pool.Exec(ctx, fmt.Sprintf(`
			CREATE OR REPLACE FUNCTION fail_on_rb_class() RETURNS trigger AS $$
			BEGIN
				IF NEW.class_id = '%s' THEN
					RAISE EXCEPTION 'injected mid-batch failure';
				END IF;
				RETURN NEW;
			END;
			$$ LANGUAGE plpgsql;
			CREATE TRIGGER trg_fail_on_rb_class
			BEFORE INSERT ON assignments
			FOR EACH ROW EXECUTE FUNCTION fail_on_rb_class();
		`, clsFail))
		if err != nil {
			t.Fatalf("create failure trigger: %v", err)
		}
		t.Cleanup(func() {
			_, _ = pool.Exec(ctx, `DROP TRIGGER IF EXISTS trg_fail_on_rb_class ON assignments; DROP FUNCTION IF EXISTS fail_on_rb_class();`)
		})

		_, _, err = asgSvc.CreateClassAssignment(ctx, teacher, clsOK1, CreateAssignmentInput{
			TitleZh:        "原子回滚测试作业",
			DueAt:          dueAt,
			Status:         "published",
			TargetClassIDs: []string{clsNoCourse, clsFail},
		})
		if err == nil {
			t.Fatalf("expected error from injected mid-batch trigger failure")
		}

		// Verify 0 assignments committed across all 3 classes
		var asgCount int
		if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM assignments WHERE class_id IN ($1, $2, $3)`, clsOK1, clsNoCourse, clsFail).Scan(&asgCount); err != nil {
			t.Fatalf("count assignments after rollback: %v", err)
		}
		if asgCount != 0 {
			t.Fatalf("expected 0 assignments after atomic rollback, got %d", asgCount)
		}

		// Verify auto-created course for clsNoCourse was also rolled back
		var crsCount int
		if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM subjects_courses WHERE class_id = $1`, clsNoCourse).Scan(&crsCount); err != nil {
			t.Fatalf("count courses after rollback: %v", err)
		}
		if crsCount != 0 {
			t.Fatalf("expected 0 courses for %s after atomic rollback, got %d", clsNoCourse, crsCount)
		}

		// Verify 0 notifications sent since transaction did not commit
		var notifCount int
		if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id = $1`, stuRB.ID).Scan(&notifCount); err != nil {
			t.Fatalf("count notifications after rollback: %v", err)
		}
		if notifCount != 0 {
			t.Fatalf("expected 0 notifications after rollback, got %d", notifCount)
		}
	})

	t.Run("TenClassesConstantSQLCountRegression", func(t *testing.T) {
		const classCount = 10
		classIDs := make([]string, classCount)
		for i := range classCount {
			cid := fmt.Sprintf("cls_perf_%02d", i)
			classIDs[i] = cid
			seedBatchTestClass(t, ctx, pool, schoolID, cid, fmt.Sprintf("平行班%d", i+1), "数学", "middle", teacher.ID)
			seedBatchTestCourse(t, ctx, pool, schoolID, fmt.Sprintf("crs_perf_%02d", i), cid, teacher.ID, "数学", "middle")
			for s := range 2 {
				stu := seedBatchTestUser(t, ctx, pool, schoolID, fmt.Sprintf("stu_perf_%02d_%d", i, s), "student", fmt.Sprintf("学生%d-%d", i, s))
				seedBatchTestEnrollment(t, ctx, pool, cid, stu.ID)
			}
		}

		tracer.Reset(true)
		primary, all, err := asgSvc.CreateClassAssignment(ctx, teacher, classIDs[0], CreateAssignmentInput{
			TitleZh:        "全年级10班联合布置性能测试",
			DueAt:          dueAt,
			Status:         "published",
			TargetClassIDs: classIDs[1:],
		})
		queries := tracer.Snapshot()
		tracer.Reset(false)

		if err != nil {
			t.Fatalf("10-class CreateClassAssignment failed: %v", err)
		}
		if len(all) != classCount || primary["id"] != all[0]["id"] {
			t.Fatalf("expected %d created assignments, got %d", classCount, len(all))
		}

		// Count non-transaction-control SQL statements (exclude BEGIN / COMMIT)
		var dataQueries []string
		var insertAsgCount, selectAsgByIDCount int
		for _, q := range queries {
			upper := strings.ToUpper(strings.TrimSpace(q))
			if upper == "BEGIN" || upper == "COMMIT" || upper == "ROLLBACK" {
				continue
			}
			dataQueries = append(dataQueries, q)
			if strings.Contains(upper, "INSERT INTO ASSIGNMENTS") {
				insertAsgCount++
			}
			if strings.Contains(upper, "FROM ASSIGNMENTS WHERE ID =") {
				selectAsgByIDCount++
			}
		}

		// Expected for M=10 (existing courses, published):
		// 1) ListTeacherClassRoles
		// 2) EnsureCoursesForClasses (SELECT DISTINCT ON)
		// 3) BatchInsertAssignmentsTx (INSERT INTO assignments ... RETURNING)
		// 4) class_enrollments batch SELECT
		// 5) notification_preferences batch SELECT
		// 6) notifications batch UNNEST INSERT
		// Total = 6 constant-time queries regardless of M (down from 60+!).
		if len(dataQueries) > 6 {
			t.Fatalf("expected <= 6 constant-time SQL queries for M=10 classes, got %d:\n%s", len(dataQueries), strings.Join(dataQueries, "\n---\n"))
		}
		if insertAsgCount != 1 {
			t.Fatalf("expected exactly 1 batch INSERT INTO assignments, got %d", insertAsgCount)
		}
		if selectAsgByIDCount != 0 {
			t.Fatalf("expected 0 GetAssignmentByID round-trips, got %d", selectAsgByIDCount)
		}

		// Verify all 20 students received notifications
		asgIDs := make([]string, len(all))
		for i, item := range all {
			asgIDs[i] = item["id"].(string)
		}
		var notifCount int
		if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE target_entity_id = ANY($1::text[])`, asgIDs).Scan(&notifCount); err != nil {
			t.Fatalf("count 10-class notifications: %v", err)
		}
		if notifCount != classCount*2 {
			t.Fatalf("expected %d notifications across 10 classes, got %d", classCount*2, notifCount)
		}
		t.Logf("M=%d classes executed %d SQL queries (tx-control excluded), %d notifications dispatched", classCount, len(dataQueries), notifCount)
	})
}

func BenchmarkCreateClassAssignment_10Classes(b *testing.B) {
	pool, tracer, ctx := setupBatchAssignmentTestPool(b)

	classRepo := repository.NewClassRepository(pool)
	asgRepo := repository.NewAssignmentRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)

	const schoolID = "sch_bench_01"
	_, err := pool.Exec(ctx, `
		INSERT INTO schools (id, code, name, name_en)
		VALUES ($1, 'BENCH01', 'Bench School', 'Bench School')
		ON CONFLICT (id) DO NOTHING
	`, schoolID)
	if err != nil {
		b.Fatalf("seed school: %v", err)
	}
	teacher := seedBatchTestUser(b, ctx, pool, schoolID, "t_bench_main", "teacher", "基准教师")

	const classCount = 10
	classIDs := make([]string, classCount)
	for i := range classCount {
		cid := fmt.Sprintf("cls_bench_%02d", i)
		classIDs[i] = cid
		seedBatchTestClass(b, ctx, pool, schoolID, cid, fmt.Sprintf("基准班%d", i+1), "数学", "middle", teacher.ID)
		seedBatchTestCourse(b, ctx, pool, schoolID, fmt.Sprintf("crs_bench_%02d", i), cid, teacher.ID, "数学", "middle")
		for s := range 3 {
			stu := seedBatchTestUser(b, ctx, pool, schoolID, fmt.Sprintf("stu_bench_%02d_%d", i, s), "student", fmt.Sprintf("基准生%d-%d", i, s))
			seedBatchTestEnrollment(b, ctx, pool, cid, stu.ID)
		}
	}

	dueAt := time.Now().UTC().Add(48 * time.Hour).Format(time.RFC3339)
	input := CreateAssignmentInput{
		TitleZh:        "基准10班联合布置",
		DueAt:          dueAt,
		Status:         "published",
		TargetClassIDs: classIDs[1:],
	}

	b.ResetTimer()
	tracer.Reset(true)
	for b.Loop() {
		_, all, err := asgSvc.CreateClassAssignment(ctx, teacher, classIDs[0], input)
		if err != nil || len(all) != classCount {
			b.Fatalf("CreateClassAssignment failed: err=%v len=%d", err, len(all))
		}
	}
	queries := tracer.Snapshot()
	tracer.Reset(false)
	b.ReportMetric(float64(len(queries))/float64(b.N), "sql/op")
}
