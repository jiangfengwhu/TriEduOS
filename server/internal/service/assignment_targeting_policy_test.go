package service

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestLatePolicyValidationAndPenaltyCalculation(t *testing.T) {
	if p, w, d, err := validateAndNormalizeLatePolicy("", 0, 0); err != nil || p != "allow" || w != 0 || d != 0 {
		t.Fatalf("empty policy should default to allow: got (%q, %d, %d, %v)", p, w, d, err)
	}
	if _, _, _, err := validateAndNormalizeLatePolicy("window", 0, 0); err == nil {
		t.Fatalf("window policy with 0 minutes should fail validation")
	}
	if _, _, _, err := validateAndNormalizeLatePolicy("deduct", 0, 150); err == nil {
		t.Fatalf("deduct policy with >100%% should fail validation")
	}
	if _, _, _, err := validateAndNormalizeLatePolicy("unknown", 0, 0); err == nil {
		t.Fatalf("unknown policy should fail validation")
	}

	due := time.Date(2026, 12, 25, 13, 0, 0, 0, time.UTC)

	// block policy
	if _, err := evaluateLateSubmissionPolicy(repository.AssignmentRecord{DueAt: due, LatePolicy: "block"}, due.Add(time.Minute)); err == nil {
		t.Fatalf("block policy should reject submission after dueAt")
	}
	if isLate, err := evaluateLateSubmissionPolicy(repository.AssignmentRecord{DueAt: due, LatePolicy: "block"}, due.Add(-time.Minute)); err != nil || isLate {
		t.Fatalf("block policy before dueAt should succeed with isLate=false, got (%v, %v)", isLate, err)
	}

	// window policy
	winRec := repository.AssignmentRecord{DueAt: due, LatePolicy: "window", LateWindowMinutes: 60}
	if isLate, err := evaluateLateSubmissionPolicy(winRec, due.Add(30*time.Minute)); err != nil || !isLate {
		t.Fatalf("window policy within 60m should succeed with isLate=true, got (%v, %v)", isLate, err)
	}
	if _, err := evaluateLateSubmissionPolicy(winRec, due.Add(61*time.Minute)); err == nil {
		t.Fatalf("window policy past 60m should reject submission")
	}

	// deduct policy
	deductRec := repository.AssignmentRecord{DueAt: due, LatePolicy: "deduct", LateDeductPercent: 15}
	finalScore, penalty := computeLatePenalty(100, deductRec, true)
	if finalScore != 85 || penalty != 15 {
		t.Fatalf("expected finalScore=85 penalty=15, got finalScore=%v penalty=%v", finalScore, penalty)
	}
	onTimeScore, onTimePenalty := computeLatePenalty(100, deductRec, false)
	if onTimeScore != 100 || onTimePenalty != 0 {
		t.Fatalf("on-time submission should have no penalty, got (%v, %v)", onTimeScore, onTimePenalty)
	}
}

func setupTargetingTestPool(t *testing.T) (*pgxpool.Pool, context.Context) {
	t.Helper()
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	t.Cleanup(cancel)

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	t.Cleanup(adminPool.Close)

	schemaName := fmt.Sprintf("test_w16_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cctx, ccancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer ccancel()
		_, _ = adminPool.Exec(cctx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        testDSN,
		MaxConns:   6,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(schema=%s) failed: %v", schemaName, err)
	}
	t.Cleanup(pool.Close)

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}
	return pool, ctx
}

func TestWave16_StudyGroupsTargetingLatePolicyAndDualReminders(t *testing.T) {
	pool, ctx := setupTargetingTestPool(t)

	classRepo := repository.NewClassRepository(pool)
	asgRepo := repository.NewAssignmentRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	authRepo := repository.NewAuthRepository(pool)

	classSvc := NewClassService(classRepo)
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)
	commSvc := NewCommunicationService(commRepo, classRepo, authRepo)

	// Seed users: teacher, otherTeacher, 3 students in class, 1 student outside class, 2 parents
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_triedu_01", Role: "teacher", DisplayName: "Lin Mei"}
	otherTeacher := &auth.AuthUser{ID: "usr_w16_other_t", SchoolID: "sch_triedu_01", Role: "teacher", DisplayName: "Other Teacher"}
	stu1 := &auth.AuthUser{ID: "usr_w16_stu1", SchoolID: "sch_triedu_01", Role: "student", DisplayName: "学生甲"}
	stu2 := &auth.AuthUser{ID: "usr_w16_stu2", SchoolID: "sch_triedu_01", Role: "student", DisplayName: "学生乙"}
	stu3 := &auth.AuthUser{ID: "usr_w16_stu3", SchoolID: "sch_triedu_01", Role: "student", DisplayName: "学生丙"}
	outsideStu := &auth.AuthUser{ID: "usr_w16_out", SchoolID: "sch_triedu_01", Role: "student", DisplayName: "外班学生"}
	par1 := &auth.AuthUser{ID: "usr_w16_par1", SchoolID: "sch_triedu_01", Role: "parent", DisplayName: "家长甲"}
	par3 := &auth.AuthUser{ID: "usr_w16_par3", SchoolID: "sch_triedu_01", Role: "parent", DisplayName: "家长丙"}

	for _, u := range []*auth.AuthUser{otherTeacher, stu1, stu2, stu3, outsideStu, par1, par3} {
		_, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role)
			 VALUES ($1, $2, $3, $4, $4, $5)`,
			u.ID, u.SchoolID, u.ID+"@test.trieduos.edu", u.DisplayName, u.Role,
		)
		if err != nil {
			t.Fatalf("insert user %s: %v", u.ID, err)
		}
	}

	// Create a dedicated class managed by teacher
	cls, _, err := classSvc.CreateClass(ctx, teacher, CreateClassInput{
		ClassName: "八年级分层实验班", GradeLevel: 8, Stage: "middle", Subject: "数学",
	})
	if err != nil {
		t.Fatalf("CreateClass failed: %v", err)
	}
	for _, s := range []*auth.AuthUser{stu1, stu2, stu3} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`,
			auth.NewID("enr", 8), cls.ID, s.ID,
		); err != nil {
			t.Fatalf("enroll %s: %v", s.ID, err)
		}
	}
	// Link parents: par1 -> stu1, par3 -> stu3
	for _, pair := range [][2]string{{par1.ID, stu1.ID}, {par3.ID, stu3.ID}} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary)
			 VALUES ($1, $2, $3, 'mother', 1)`,
			auth.NewID("psl", 8), pair[0], pair[1],
		); err != nil {
			t.Fatalf("link parent %s->%s: %v", pair[0], pair[1], err)
		}
	}

	// 1. Study Group CRUD & Authz
	_, err = classSvc.CreateClassStudyGroup(ctx, otherTeacher, cls.ID, StudyGroupInput{
		Name: "越权组", Tier: "foundation", StudentIDs: []string{stu1.ID},
	})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "non-owner teacher create study group")

	_, err = classSvc.CreateClassStudyGroup(ctx, teacher, cls.ID, StudyGroupInput{
		Name: "非法成员组", Tier: "foundation", StudentIDs: []string{outsideStu.ID},
	})
	assertAPIErrorStatus(t, err, http.StatusBadRequest, "non-enrolled student in study group")

	grp, err := classSvc.CreateClassStudyGroup(ctx, teacher, cls.ID, StudyGroupInput{
		Name: "基础巩固组", Tier: "foundation", Description: "基础层", StudentIDs: []string{stu1.ID},
	})
	if err != nil {
		t.Fatalf("CreateClassStudyGroup failed: %v", err)
	}
	if grp.Tier != "foundation" || len(grp.StudentIDs) != 1 || grp.StudentIDs[0] != stu1.ID {
		t.Fatalf("unexpected created group: %+v", grp)
	}

	groups, err := classSvc.ListClassStudyGroups(ctx, teacher, cls.ID)
	if err != nil || len(groups) != 1 {
		t.Fatalf("ListClassStudyGroups expected 1, got %d (err=%v)", len(groups), err)
	}

	updatedGrp, err := classSvc.UpdateClassStudyGroup(ctx, teacher, cls.ID, grp.ID, StudyGroupInput{
		Name: "基础巩固组A", Tier: "foundation", StudentIDs: []string{stu1.ID},
	})
	if err != nil || updatedGrp.Name != "基础巩固组A" {
		t.Fatalf("UpdateClassStudyGroup failed: %+v, err=%v", updatedGrp, err)
	}

	// 2. Targeted Assignment Distribution (group {stu1} ∪ direct {stu2} => {stu1, stu2}; stu3 excluded)
	dueFuture := time.Now().UTC().Add(48 * time.Hour).Format(time.RFC3339)
	asgMap, _, err := asgSvc.CreateClassAssignment(ctx, teacher, cls.ID, CreateAssignmentInput{
		TitleZh:          "分层定向练习",
		DueAt:            dueFuture,
		MaxScore:         100,
		Status:           "published",
		TargetGroupIDs:   []string{grp.ID},
		TargetStudentIDs: []string{stu2.ID},
		LatePolicy:       "allow",
	})
	if err != nil {
		t.Fatalf("CreateClassAssignment targeted failed: %v", err)
	}
	targetedAsgID := asgMap["id"].(string)

	// Verify new assignment notifications only went to stu1 & stu2, NOT stu3
	var notifCountTarget, notifCountExcluded int
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE target_entity_id = $1 AND user_id = ANY($2)`, targetedAsgID, []string{stu1.ID, stu2.ID}).Scan(&notifCountTarget)
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE target_entity_id = $1 AND user_id = $2`, targetedAsgID, stu3.ID).Scan(&notifCountExcluded)
	if notifCountTarget != 2 || notifCountExcluded != 0 {
		t.Fatalf("expected 2 target notifications and 0 excluded, got target=%d excluded=%d", notifCountTarget, notifCountExcluded)
	}

	// Verify teacher class assignment denominator totalStudents == 2 (not 3)
	teacherAsgs, err := asgSvc.ListClassAssignments(ctx, teacher, cls.ID)
	if err != nil || len(teacherAsgs) != 1 {
		t.Fatalf("ListClassAssignments teacher failed: len=%d err=%v", len(teacherAsgs), err)
	}
	if teacherAsgs[0]["totalStudents"] != 2 {
		t.Fatalf("expected targeted totalStudents=2, got %v", teacherAsgs[0]["totalStudents"])
	}

	// Verify ListAssignmentSubmissions only returns 2 targeted students
	subListRes, err := asgSvc.ListAssignmentSubmissions(ctx, teacher, targetedAsgID)
	if err != nil {
		t.Fatalf("ListAssignmentSubmissions failed: %v", err)
	}
	subsSlice := subListRes["submissions"].([]map[string]any)
	if len(subsSlice) != 2 {
		t.Fatalf("expected 2 targeted students in submissions list, got %d", len(subsSlice))
	}

	// Verify stu1 sees it, stu3 does NOT see it in ListStudentAssignments / ListClassAssignments
	stu1Asgs, err := asgSvc.ListStudentAssignments(ctx, stu1)
	if err != nil || len(stu1Asgs) != 1 {
		t.Fatalf("stu1 should see 1 targeted assignment, got %d (err=%v)", len(stu1Asgs), err)
	}
	stu3Asgs, err := asgSvc.ListStudentAssignments(ctx, stu3)
	if err != nil || len(stu3Asgs) != 0 {
		t.Fatalf("stu3 should see 0 targeted assignments, got %d (err=%v)", len(stu3Asgs), err)
	}

	// Verify non-target stu3 gets 403 on GetAssignmentDetail, StartAssignmentAttempt, SubmitAssignment, UnsubmitAssignment
	_, err = asgSvc.GetAssignmentDetail(ctx, stu3, targetedAsgID)
	assertAPIErrorStatus(t, err, http.StatusForbidden, "stu3 GetAssignmentDetail")
	_, err = asgSvc.StartAssignmentAttempt(ctx, stu3, targetedAsgID)
	assertAPIErrorStatus(t, err, http.StatusForbidden, "stu3 StartAssignmentAttempt")
	_, err = asgSvc.SubmitAssignment(ctx, stu3, targetedAsgID, SubmitAssignmentInput{Content: "sneaky"})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "stu3 SubmitAssignment")
	_, err = asgSvc.UnsubmitAssignment(ctx, stu3, targetedAsgID)
	assertAPIErrorStatus(t, err, http.StatusForbidden, "stu3 UnsubmitAssignment")

	// Verify parent isolation: par1 (child stu1) sees it, par3 (child stu3) does NOT see it & gets 403 on detail
	par1Hub, err := commSvc.GetChildHub(ctx, par1, stu1.ID)
	if err != nil {
		t.Fatalf("par1 GetChildHub failed: %v", err)
	}
	if len(par1Hub["assignments"].([]map[string]any)) != 1 {
		t.Fatalf("par1 should see 1 targeted assignment for stu1")
	}
	par3Hub, err := commSvc.GetChildHub(ctx, par3, stu3.ID)
	if err != nil {
		t.Fatalf("par3 GetChildHub failed: %v", err)
	}
	if len(par3Hub["assignments"].([]map[string]any)) != 0 {
		t.Fatalf("par3 should see 0 targeted assignments for stu3")
	}
	_, err = asgSvc.GetAssignmentDetail(ctx, par3, targetedAsgID)
	assertAPIErrorStatus(t, err, http.StatusForbidden, "par3 GetAssignmentDetail")

	// 3. Manual Dual-Channel Reminder & 12h Dedup
	// stu2 submits, leaving only stu1 missing (stu3 is not targeted)
	if _, err := asgSvc.SubmitAssignment(ctx, stu2, targetedAsgID, SubmitAssignmentInput{Content: "done"}); err != nil {
		t.Fatalf("stu2 submit failed: %v", err)
	}
	remRes, err := asgSvc.RemindMissingStudents(ctx, teacher, targetedAsgID, nil)
	if err != nil {
		t.Fatalf("RemindMissingStudents failed: %v", err)
	}
	if remRes["remindedStudents"] != 1 || remRes["remindedParents"] != 1 || remRes["alreadyRemindedCount"] != 0 || remRes["remindedCount"] != 1 {
		t.Fatalf("unexpected first remind result: %+v", remRes)
	}
	// Verify parent notification has role='parent' and child_student_id=stu1.ID
	var parNotifCount int
	_ = pool.QueryRow(ctx,
		`SELECT COUNT(*) FROM notifications
		 WHERE target_entity_id = $1 AND user_id = $2 AND role = 'parent' AND child_student_id = $3`,
		targetedAsgID, par1.ID, stu1.ID,
	).Scan(&parNotifCount)
	if parNotifCount != 1 {
		t.Fatalf("expected 1 parent reminder notification with child_student_id, got %d", parNotifCount)
	}
	// Second call within 12h must dedup
	remRes2, err := asgSvc.RemindMissingStudents(ctx, teacher, targetedAsgID, nil)
	if err != nil {
		t.Fatalf("second RemindMissingStudents failed: %v", err)
	}
	if remRes2["remindedStudents"] != 0 || remRes2["alreadyRemindedCount"] != 1 {
		t.Fatalf("expected dedup on second remind, got %+v", remRes2)
	}

	// 4. Late Policies (block, window, deduct + pure objective auto-grade preserving is_late=true)
	pastDue := time.Now().UTC().Add(-2 * time.Hour).Format(time.RFC3339)

	// 4a. block
	blockAsg, _, err := asgSvc.CreateClassAssignment(ctx, teacher, cls.ID, CreateAssignmentInput{
		TitleZh: "截止即锁定", DueAt: pastDue, MaxScore: 100, Status: "published", LatePolicy: "block",
	})
	if err != nil {
		t.Fatalf("create block asg: %v", err)
	}
	_, err = asgSvc.SubmitAssignment(ctx, stu1, blockAsg["id"].(string), SubmitAssignmentInput{Content: "late"})
	assertAPIErrorStatus(t, err, http.StatusBadRequest, "block policy late submit")

	// 4b. window (expired: 30m window when due was 2h ago)
	winExpiredAsg, _, err := asgSvc.CreateClassAssignment(ctx, teacher, cls.ID, CreateAssignmentInput{
		TitleZh: "窗口已过期", DueAt: pastDue, MaxScore: 100, Status: "published", LatePolicy: "window", LateWindowMinutes: 30,
	})
	if err != nil {
		t.Fatalf("create expired window asg: %v", err)
	}
	_, err = asgSvc.SubmitAssignment(ctx, stu1, winExpiredAsg["id"].(string), SubmitAssignmentInput{Content: "too late"})
	assertAPIErrorStatus(t, err, http.StatusBadRequest, "expired window late submit")

	// 4c. window (active: 240m window when due was 2h ago)
	winActiveAsg, _, err := asgSvc.CreateClassAssignment(ctx, teacher, cls.ID, CreateAssignmentInput{
		TitleZh: "窗口内补交", DueAt: pastDue, MaxScore: 100, Status: "published", LatePolicy: "window", LateWindowMinutes: 240,
	})
	if err != nil {
		t.Fatalf("create active window asg: %v", err)
	}
	winSub, err := asgSvc.SubmitAssignment(ctx, stu1, winActiveAsg["id"].(string), SubmitAssignmentInput{Content: "within grace"})
	if err != nil || winSub["isLate"] != true || winSub["status"] != "late" {
		t.Fatalf("expected active window submit to succeed with isLate=true status=late, got %+v err=%v", winSub, err)
	}

	// 4d. deduct + pure objective auto-grade => status='graded' AND isLate=true AND latePenaltyApplied=20
	deductAsg, _, err := asgSvc.CreateClassAssignment(ctx, teacher, cls.ID, CreateAssignmentInput{
		TitleZh:           "逾期扣分客观测验",
		DueAt:             pastDue,
		MaxScore:          100,
		Status:            "published",
		AssignmentType:    "quiz",
		LatePolicy:        "deduct",
		LateDeductPercent: 20,
		Questions: []AssignmentQuestion{
			{ID: "q1", Prompt: "1+1=?", Points: 100, Type: "multiple-choice", Options: []string{"A. 1", "B. 2"}, AnswerKey: "B"},
		},
	})
	if err != nil {
		t.Fatalf("create deduct quiz asg: %v", err)
	}
	deductSub, err := asgSvc.SubmitAssignment(ctx, stu1, deductAsg["id"].(string), SubmitAssignmentInput{
		QuizAnswers: []map[string]any{{"questionId": "q1", "answer": "B"}},
	})
	if err != nil {
		t.Fatalf("deduct quiz submit failed: %v", err)
	}
	if deductSub["status"] != "graded" || deductSub["isLate"] != true || deductSub["latePenaltyApplied"] != 20.0 {
		t.Fatalf("expected status=graded, isLate=true, latePenaltyApplied=20, got %+v", deductSub)
	}
	scorePtr, ok := deductSub["score"].(*float64)
	if !ok || scorePtr == nil || *scorePtr != 80.0 {
		t.Fatalf("expected deducted score 80.0, got %#v", deductSub["score"])
	}
	// Verify DB persisted is_late = true even with status = 'graded'
	var dbIsLate bool
	var dbPenalty float64
	var dbStatus string
	if err := pool.QueryRow(ctx, `SELECT status, is_late, late_penalty_applied FROM submissions WHERE id = $1`, deductSub["id"]).Scan(&dbStatus, &dbIsLate, &dbPenalty); err != nil {
		t.Fatalf("query persisted submission: %v", err)
	}
	if dbStatus != "graded" || !dbIsLate || dbPenalty != 20.0 {
		t.Fatalf("expected DB status=graded is_late=true penalty=20, got (%s, %v, %v)", dbStatus, dbIsLate, dbPenalty)
	}

	// 5. Background Auto-Reminder Concurrency Idempotency & Graceful Shutdown
	autoMin := 120
	dueSoon := time.Now().UTC().Add(30 * time.Minute).Format(time.RFC3339)
	autoAsg, _, err := asgSvc.CreateClassAssignment(ctx, teacher, cls.ID, CreateAssignmentInput{
		TitleZh:                 "临期自动催交作业",
		DueAt:                   dueSoon,
		MaxScore:                100,
		Status:                  "published",
		TargetStudentIDs:        []string{stu1.ID},
		AutoRemindBeforeMinutes: &autoMin,
	})
	if err != nil {
		t.Fatalf("create auto-remind asg: %v", err)
	}
	autoAsgID := autoAsg["id"].(string)

	// Run 2 concurrent RunAutoRemindOnce calls; atomic conditional UPDATE guarantees strictly 1 claim
	var wg sync.WaitGroup
	results := make([]AutoRemindRunResult, 2)
	for i := range 2 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			r, runErr := asgSvc.RunAutoRemindOnce(ctx)
			if runErr != nil {
				t.Errorf("RunAutoRemindOnce[%d] error: %v", idx, runErr)
				return
			}
			results[idx] = r
		}(i)
	}
	wg.Wait()

	totalClaimed := results[0].ClaimedAssignments + results[1].ClaimedAssignments
	totalRemStu := results[0].RemindedStudents + results[1].RemindedStudents
	totalRemPar := results[0].RemindedParents + results[1].RemindedParents
	if totalClaimed != 1 || totalRemStu != 1 || totalRemPar != 1 {
		t.Fatalf("expected exactly 1 claimed, 1 student reminded, 1 parent reminded across concurrent runs; got claimed=%d stu=%d par=%d", totalClaimed, totalRemStu, totalRemPar)
	}
	// Verify DB auto_reminded_at is set and subsequent run claims 0
	var autoRemindedAt *time.Time
	_ = pool.QueryRow(ctx, `SELECT auto_reminded_at FROM assignments WHERE id = $1`, autoAsgID).Scan(&autoRemindedAt)
	if autoRemindedAt == nil {
		t.Fatalf("expected auto_reminded_at to be populated")
	}
	resAfter, err := asgSvc.RunAutoRemindOnce(ctx)
	if err != nil || resAfter.ClaimedAssignments != 0 {
		t.Fatalf("expected 0 claimed on subsequent run, got %+v err=%v", resAfter, err)
	}

	// Verify StartAutoRemindLoop + graceful Shutdown exits promptly
	loopCtx, loopCancel := context.WithCancel(context.Background())
	asgSvc.StartAutoRemindLoop(loopCtx, 10*time.Millisecond)
	time.Sleep(25 * time.Millisecond)
	loopCancel()
	shutCtx, shutCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer shutCancel()
	if err := asgSvc.Shutdown(shutCtx); err != nil {
		t.Fatalf("AssignmentService Shutdown failed: %v", err)
	}

	// Cleanup: delete study group
	if err := classSvc.DeleteClassStudyGroup(ctx, teacher, cls.ID, grp.ID); err != nil {
		t.Fatalf("DeleteClassStudyGroup failed: %v", err)
	}
}
