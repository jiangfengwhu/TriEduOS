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
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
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

	// 2b. Verify Gradebook targeted denominators, Student 360 filtering, AI Weekly Report filtering, and targetScope validation
	gb, err := asgSvc.GetClassGradebook(ctx, teacher, cls.ID)
	if err != nil {
		t.Fatalf("GetClassGradebook failed: %v", err)
	}
	gbAsgs := gb["assignments"].([]gradebookAssignmentCol)
	if len(gbAsgs) != 1 || gbAsgs[0].TargetStudentCount != 2 || gbAsgs[0].CompletionRate != 50 {
		t.Fatalf("expected gradebook targeted assignment TargetStudentCount=2 CompletionRate=50, got %+v", gbAsgs)
	}
	if gb["overallCompletionRate"] != 50.0 {
		t.Fatalf("expected gradebook overallCompletionRate=50, got %v", gb["overallCompletionRate"])
	}
	gbStudents := gb["students"].([]map[string]any)
	for _, row := range gbStudents {
		if row["studentId"] == stu3.ID {
			scoresMap := row["scores"].(map[string]any)
			cell := scoresMap[targetedAsgID].(map[string]any)
			if cell["status"] != "not_assigned" {
				t.Fatalf("expected stu3 cell status=not_assigned, got %+v", cell)
			}
			if row["totalAssignments"] != 0 || row["completionRate"] != 0.0 {
				t.Fatalf("expected stu3 totalAssignments=0 completionRate=0, got total=%v rate=%v", row["totalAssignments"], row["completionRate"])
			}
		}
	}

	twRepo := repository.NewTeacherWorkflowRepository(pool)
	twSvc := NewTeacherWorkflowService(twRepo, asgRepo, classRepo, nil)
	profileStu1, err := twSvc.GetStudentProfile360(ctx, teacher, cls.ID, stu1.ID)
	if err != nil {
		t.Fatalf("GetStudentProfile360 stu1 failed: %v", err)
	}
	if len(profileStu1["recentScores"].([]map[string]any)) != 1 {
		t.Fatalf("expected stu1 360 profile to include 1 targeted assignment, got %d", len(profileStu1["recentScores"].([]map[string]any)))
	}
	profileStu3, err := twSvc.GetStudentProfile360(ctx, teacher, cls.ID, stu3.ID)
	if err != nil {
		t.Fatalf("GetStudentProfile360 stu3 failed: %v", err)
	}
	if len(profileStu3["recentScores"].([]map[string]any)) != 0 {
		t.Fatalf("expected stu3 360 profile to exclude non-target assignment, got %d", len(profileStu3["recentScores"].([]map[string]any)))
	}

	aiRepo := repository.NewAIRepository(pool)
	startDate := time.Now().UTC().Add(-24 * time.Hour).Format("2006-01-02")
	endDate := time.Now().UTC().Add(72 * time.Hour).Format("2006-01-02")
	aggStu1, err := aiRepo.AggregateWeeklyPeriodData(ctx, stu1.ID, []string{cls.ID}, startDate, endDate, "zh-CN")
	if err != nil {
		t.Fatalf("AggregateWeeklyPeriodData stu1 failed: %v", err)
	}
	if aggStu1.TotalAssignments != 1 {
		t.Fatalf("expected stu1 AI weekly report TotalAssignments=1, got %d", aggStu1.TotalAssignments)
	}
	aggStu3, err := aiRepo.AggregateWeeklyPeriodData(ctx, stu3.ID, []string{cls.ID}, startDate, endDate, "zh-CN")
	if err != nil {
		t.Fatalf("AggregateWeeklyPeriodData stu3 failed: %v", err)
	}
	if aggStu3.TotalAssignments != 0 {
		t.Fatalf("expected stu3 AI weekly report TotalAssignments=0, got %d", aggStu3.TotalAssignments)
	}

	_, _, err = asgSvc.CreateClassAssignment(ctx, teacher, cls.ID, CreateAssignmentInput{
		TitleZh: "空分组拦截", DueAt: dueFuture, TargetScope: "groups", TargetGroupIDs: []string{},
	})
	assertAPIErrorStatus(t, err, http.StatusBadRequest, "empty groups with targetScope=groups")
	_, _, err = asgSvc.CreateClassAssignment(ctx, teacher, cls.ID, CreateAssignmentInput{
		TitleZh: "空学生拦截", DueAt: dueFuture, TargetScope: "students", TargetStudentIDs: []string{},
	})
	assertAPIErrorStatus(t, err, http.StatusBadRequest, "empty students with targetScope=students")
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

func TestParseTargetStudentIDSet(t *testing.T) {
	// Whole-class / trivial / malformed JSON should be visible to all students.
	wholeClassCases := []string{"", "   ", "[]", "  []  ", "null", "{invalid-json", `["", "  "]`}
	for _, raw := range wholeClassCases {
		set := parseTargetStudentIDSet(raw)
		if len(set) != 0 {
			t.Fatalf("parseTargetStudentIDSet(%q) expected empty set, got len=%d", raw, len(set))
		}
		if !set.Contains("stu_1") || !set.Contains("") {
			t.Fatalf("whole-class set for %q should allow any student", raw)
		}
		if !set.ContainsAny([]string{"stu_1"}) || !set.ContainsAny(nil) {
			t.Fatalf("whole-class set for %q should satisfy ContainsAny", raw)
		}
		if !isAssignmentVisibleToStudent(raw, "stu_1") {
			t.Fatalf("isAssignmentVisibleToStudent(%q, stu_1) expected true", raw)
		}
	}

	// Targeted set: deduplicated, trimmed, O(1) lookup.
	targetedRaw := `["stu_1", " stu_2 ", "stu_1", "", "   "]`
	set := parseTargetStudentIDSet(targetedRaw)
	if len(set) != 2 {
		t.Fatalf("expected 2 unique targeted students, got %d (%v)", len(set), set)
	}
	if !set.Contains("stu_1") || !set.Contains(" stu_2 ") {
		t.Fatalf("expected stu_1 and stu_2 to be visible")
	}
	if set.Contains("stu_3") || set.Contains("") || set.Contains("   ") {
		t.Fatalf("expected non-target or blank student IDs to be rejected")
	}
	if !set.ContainsAny([]string{"stu_x", "stu_2"}) {
		t.Fatalf("expected ContainsAny to match stu_2")
	}
	if set.ContainsAny([]string{"stu_x", "stu_y", ""}) {
		t.Fatalf("expected ContainsAny to return false when no student matches")
	}
	if !isAssignmentVisibleToAnyStudent(targetedRaw, []string{"stu_1"}) || isAssignmentVisibleToAnyStudent(targetedRaw, []string{"stu_9"}) {
		t.Fatalf("isAssignmentVisibleToAnyStudent mismatch for targeted assignment")
	}
}

func TestBuildAssignmentReminderNotifications(t *testing.T) {
	// Empty missing students produces no notifications.
	notifs, remStu, remPar, skipped := buildAssignmentReminderNotifications(
		"sch_1", "asg_1", "数学作业", "", nil, nil, nil, true,
	)
	if len(notifs) != 0 || remStu != 0 || remPar != 0 || skipped != 0 {
		t.Fatalf("expected empty result for no missing students, got len=%d stu=%d par=%d skip=%d", len(notifs), remStu, remPar, skipped)
	}

	names := map[string]repository.StudentDisplayName{
		"stu_1": {Zh: "张小明", En: "Xiaoming"},
		// stu_2 intentionally missing to test fallback name ("孩子" / "Your child")
	}
	parents := map[string][]string{
		"stu_1": {"par_1a", "par_1b"},
		"stu_2": {"par_2"},
		// stu_3 has no linked parents
	}
	notifs, remStu, remPar, skipped = buildAssignmentReminderNotifications(
		"sch_1", "asg_1", "数学作业", "", []string{"stu_1", "stu_2", "stu_3"}, names, parents, true,
	)
	if remStu != 3 || remPar != 3 || skipped != 1 || len(notifs) != 6 {
		t.Fatalf("expected stu=3 par=3 skipped=1 notifs=6, got stu=%d par=%d skipped=%d notifs=%d", remStu, remPar, skipped, len(notifs))
	}

	var sawFallbackParent bool
	for _, n := range notifs {
		if n.TargetEntityID == nil || *n.TargetEntityID != "asg_1" {
			t.Fatalf("expected TargetEntityID=asg_1, got %v", n.TargetEntityID)
		}
		if n.Role == "parent" && n.UserID == "par_2" {
			if n.ChildStudentID == nil || *n.ChildStudentID != "stu_2" {
				t.Fatalf("expected ChildStudentID=stu_2 for par_2, got %v", n.ChildStudentID)
			}
			if !strings.Contains(n.Title, "孩子") || !strings.Contains(n.TitleEn, "Your child") {
				t.Fatalf("expected fallback child name in parent notification, got zh=%q en=%q", n.Title, n.TitleEn)
			}
			sawFallbackParent = true
		}
	}
	if !sawFallbackParent {
		t.Fatalf("expected to inspect par_2 notification")
	}
}

// fakeAutoRemindStore simulates a PostgreSQL store with FOR UPDATE SKIP LOCKED row locks
// and transactional rollback/commit semantics for unit testing RunAutoRemindOnce.
type fakeAutoRemindStore struct {
	mu                   sync.Mutex
	candidates           []repository.AutoRemindCandidate
	reminded             map[string]bool
	locked               map[string]bool
	enrolledByClass      map[string][]string
	submittedByAssign    map[string]map[string]struct{}
	studentNamesByID     map[string]repository.StudentDisplayName
	parentLinksByStudent map[string][]string
	committedNotifs      []repository.NotificationInput

	txCount          int
	lockCalls        int
	enrollCalls      int
	submitCalls      int
	nameCalls        int
	parentCalls      int
	dispatchCalls    int
	markCalls        int
	lastNameReqCount int

	dispatchDelay time.Duration
	onDispatch    func(attempt int, items []repository.NotificationInput) error
	onMark        func(attempt int, ids []string) error
}

func newFakeAutoRemindStore() *fakeAutoRemindStore {
	return &fakeAutoRemindStore{
		reminded:             make(map[string]bool),
		locked:               make(map[string]bool),
		enrolledByClass:      make(map[string][]string),
		submittedByAssign:    make(map[string]map[string]struct{}),
		studentNamesByID:     make(map[string]repository.StudentDisplayName),
		parentLinksByStudent: make(map[string][]string),
	}
}

func (st *fakeAutoRemindStore) RunTx(ctx context.Context, fn func(tx repository.AutoRemindTx) error) error {
	st.mu.Lock()
	st.txCount++
	st.mu.Unlock()

	tx := &fakeAutoRemindTx{
		store:       st,
		lockedIDs:   make([]string, 0),
		stagedNotif: make([]repository.NotificationInput, 0),
		stagedMark:  make([]string, 0),
	}
	err := fn(tx)

	st.mu.Lock()
	defer st.mu.Unlock()
	defer func() {
		for _, id := range tx.lockedIDs {
			delete(st.locked, id)
		}
	}()
	if err != nil {
		// Rollback: discard staged notifications and staged auto_reminded_at marks.
		return err
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	// Commit atomically.
	st.committedNotifs = append(st.committedNotifs, tx.stagedNotif...)
	for _, id := range tx.stagedMark {
		st.reminded[id] = true
	}
	return nil
}

type fakeAutoRemindTx struct {
	store       *fakeAutoRemindStore
	lockedIDs   []string
	stagedNotif []repository.NotificationInput
	stagedMark  []string
}

func (t *fakeAutoRemindTx) LockAutoRemindCandidates(ctx context.Context, limit int) ([]repository.AutoRemindCandidate, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	t.store.mu.Lock()
	defer t.store.mu.Unlock()
	t.store.lockCalls++
	out := make([]repository.AutoRemindCandidate, 0, limit)
	for _, c := range t.store.candidates {
		if t.store.reminded[c.ID] || t.store.locked[c.ID] {
			continue
		}
		t.store.locked[c.ID] = true
		t.lockedIDs = append(t.lockedIDs, c.ID)
		out = append(out, c)
		if len(out) >= limit {
			break
		}
	}
	return out, nil
}

func (t *fakeAutoRemindTx) ListEnrolledStudentsByClassIDs(ctx context.Context, classIDs []string) (map[string][]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	t.store.mu.Lock()
	defer t.store.mu.Unlock()
	t.store.enrollCalls++
	out := make(map[string][]string, len(classIDs))
	for _, cid := range classIDs {
		out[cid] = append([]string(nil), t.store.enrolledByClass[cid]...)
	}
	return out, nil
}

func (t *fakeAutoRemindTx) ListSubmittedStudentsByAssignmentIDs(ctx context.Context, assignmentIDs []string) (map[string]map[string]struct{}, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	t.store.mu.Lock()
	defer t.store.mu.Unlock()
	t.store.submitCalls++
	out := make(map[string]map[string]struct{}, len(assignmentIDs))
	for _, aid := range assignmentIDs {
		if s := t.store.submittedByAssign[aid]; len(s) > 0 {
			cp := make(map[string]struct{}, len(s))
			for k := range s {
				cp[k] = struct{}{}
			}
			out[aid] = cp
		}
	}
	return out, nil
}

func (t *fakeAutoRemindTx) ListStudentDisplayNames(ctx context.Context, studentIDs []string) (map[string]repository.StudentDisplayName, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	t.store.mu.Lock()
	defer t.store.mu.Unlock()
	t.store.nameCalls++
	t.store.lastNameReqCount = len(studentIDs)
	out := make(map[string]repository.StudentDisplayName, len(studentIDs))
	for _, sid := range studentIDs {
		if v, ok := t.store.studentNamesByID[sid]; ok {
			out[sid] = v
		}
	}
	return out, nil
}

func (t *fakeAutoRemindTx) ListParentLinksByStudentIDs(ctx context.Context, studentIDs []string) (map[string][]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	t.store.mu.Lock()
	defer t.store.mu.Unlock()
	t.store.parentCalls++
	out := make(map[string][]string, len(studentIDs))
	for _, sid := range studentIDs {
		if v := t.store.parentLinksByStudent[sid]; len(v) > 0 {
			out[sid] = append([]string(nil), v...)
		}
	}
	return out, nil
}

func (t *fakeAutoRemindTx) DispatchNotifications(ctx context.Context, items []repository.NotificationInput) error {
	t.store.mu.Lock()
	t.store.dispatchCalls++
	attempt := t.store.dispatchCalls
	delay := t.store.dispatchDelay
	hook := t.store.onDispatch
	t.store.mu.Unlock()

	if delay > 0 {
		select {
		case <-time.After(delay):
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if hook != nil {
		if err := hook(attempt, items); err != nil {
			return err
		}
	}
	t.stagedNotif = append(t.stagedNotif, items...)
	return nil
}

func (t *fakeAutoRemindTx) MarkAssignmentsAutoReminded(ctx context.Context, assignmentIDs []string) (int64, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	t.store.mu.Lock()
	t.store.markCalls++
	attempt := t.store.markCalls
	hook := t.store.onMark
	t.store.mu.Unlock()

	if hook != nil {
		if err := hook(attempt, assignmentIDs); err != nil {
			return 0, err
		}
	}
	t.stagedMark = append(t.stagedMark, assignmentIDs...)
	return int64(len(assignmentIDs)), nil
}

func TestRunAutoRemindOnce_BatchPreloadAndSubBatching(t *testing.T) {
	store := newFakeAutoRemindStore()
	// 3 assignments in 2 classes:
	// - asg_1 (cls_1, whole class): stu_1 missing, stu_2 submitted, stu_1 duplicated in enrollment
	// - asg_2 (cls_1, targeted to stu_1 only): stu_1 missing (shared student across asg_1 & asg_2)
	// - asg_3 (cls_2, whole class): all submitted -> 0 missing, still marked auto_reminded_at
	store.candidates = []repository.AutoRemindCandidate{
		{ID: "asg_1", ClassID: "cls_1", SchoolID: "sch_1", TitleZh: "语文阅读", TitleEn: "Reading", TargetStudentIDsJSON: "[]"},
		{ID: "asg_2", ClassID: "cls_1", SchoolID: "sch_1", TitleZh: "语文写作", TitleEn: "Writing", TargetStudentIDsJSON: `["stu_1"]`},
		{ID: "asg_3", ClassID: "cls_2", SchoolID: "sch_1", TitleZh: "全员已交", TitleEn: "Done", TargetStudentIDsJSON: "[]"},
	}
	store.enrolledByClass["cls_1"] = []string{"stu_1", "stu_1", "stu_2"}
	store.enrolledByClass["cls_2"] = []string{"stu_3"}
	store.submittedByAssign["asg_1"] = map[string]struct{}{"stu_2": {}}
	store.submittedByAssign["asg_3"] = map[string]struct{}{"stu_3": {}}
	store.studentNamesByID["stu_1"] = repository.StudentDisplayName{Zh: "学生一", En: "Student One"}
	store.parentLinksByStudent["stu_1"] = []string{"par_1"}

	svc := &AssignmentService{autoRemindTxRunner: store.RunTx}
	res, err := svc.RunAutoRemindOnce(context.Background())
	if err != nil {
		t.Fatalf("RunAutoRemindOnce failed: %v", err)
	}
	if res.ScannedAssignments != 3 || res.ClaimedAssignments != 3 || res.RemindedStudents != 2 || res.RemindedParents != 2 {
		t.Fatalf("unexpected result: %+v", res)
	}
	// Constant batch calls (1 tx, 1 call per preload/dispatch/mark).
	if store.txCount != 1 || store.enrollCalls != 1 || store.submitCalls != 1 || store.nameCalls != 1 || store.parentCalls != 1 || store.dispatchCalls != 1 || store.markCalls != 1 {
		t.Fatalf("expected 1 batch call per operation, got tx=%d enroll=%d submit=%d name=%d parent=%d dispatch=%d mark=%d",
			store.txCount, store.enrollCalls, store.submitCalls, store.nameCalls, store.parentCalls, store.dispatchCalls, store.markCalls)
	}
	// stu_1 appeared missing in both asg_1 and asg_2, but should be deduplicated to 1 ID in name lookup.
	if store.lastNameReqCount != 1 {
		t.Fatalf("expected deduplicated student lookup count=1, got %d", store.lastNameReqCount)
	}
	if len(store.committedNotifs) != 4 {
		t.Fatalf("expected 4 committed notifications (2 student + 2 parent), got %d", len(store.committedNotifs))
	}

	// Verify sub-batching and 100-assignment per-run cap (60 candidates -> 3 sub-batches: 25, 25, 10).
	store2 := newFakeAutoRemindStore()
	for i := range 60 {
		store2.candidates = append(store2.candidates, repository.AutoRemindCandidate{
			ID:                   fmt.Sprintf("asg_%03d", i),
			ClassID:              "cls_empty",
			SchoolID:             "sch_1",
			TitleZh:              fmt.Sprintf("作业%d", i),
			TargetStudentIDsJSON: "[]",
		})
	}
	svc2 := &AssignmentService{autoRemindTxRunner: store2.RunTx}
	res2, err := svc2.RunAutoRemindOnce(context.Background())
	if err != nil {
		t.Fatalf("RunAutoRemindOnce(60) failed: %v", err)
	}
	if res2.ScannedAssignments != 60 || res2.ClaimedAssignments != 60 || store2.txCount != 3 {
		t.Fatalf("expected 60 claimed in 3 sub-batches, got res=%+v txCount=%d", res2, store2.txCount)
	}
	// When no students are missing, name/parent/dispatch queries must be skipped completely.
	if store2.nameCalls != 0 || store2.parentCalls != 0 || store2.dispatchCalls != 0 {
		t.Fatalf("expected 0 contact/dispatch calls when no students missing, got name=%d parent=%d dispatch=%d",
			store2.nameCalls, store2.parentCalls, store2.dispatchCalls)
	}
}

func TestRunAutoRemindOnce_RollbackAndRetryOnFailureOrTimeout(t *testing.T) {
	store := newFakeAutoRemindStore()
	for i := range 30 {
		store.candidates = append(store.candidates, repository.AutoRemindCandidate{
			ID:                   fmt.Sprintf("asg_%02d", i),
			ClassID:              "cls_1",
			SchoolID:             "sch_1",
			TitleZh:              fmt.Sprintf("临期作业%d", i),
			TargetStudentIDsJSON: "[]",
		})
	}
	store.enrolledByClass["cls_1"] = []string{"stu_1"}
	store.studentNamesByID["stu_1"] = repository.StudentDisplayName{Zh: "学生一", En: "Student One"}
	store.parentLinksByStudent["stu_1"] = []string{"par_1"}

	// Sub-batch 1 (25 assignments) succeeds; sub-batch 2 (5 assignments) fails with timeout on first attempt.
	store.onDispatch = func(attempt int, _ []repository.NotificationInput) error {
		if attempt == 2 {
			return context.DeadlineExceeded
		}
		return nil
	}

	svc := &AssignmentService{autoRemindTxRunner: store.RunTx}
	res1, err := svc.RunAutoRemindOnce(context.Background())
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected DeadlineExceeded on sub-batch 2, got err=%v", err)
	}
	// Sub-batch 1 (25) committed; sub-batch 2 (5) rolled back cleanly.
	if res1.ClaimedAssignments != 25 || res1.RemindedStudents != 25 || res1.RemindedParents != 25 {
		t.Fatalf("expected 25 committed from sub-batch 1, got %+v", res1)
	}
	if len(store.reminded) != 25 || len(store.committedNotifs) != 50 {
		t.Fatalf("expected 25 reminded & 50 notifications persisted, got reminded=%d notifs=%d", len(store.reminded), len(store.committedNotifs))
	}
	if len(store.locked) != 0 {
		t.Fatalf("expected all row locks released after rollback, got %d locked", len(store.locked))
	}

	// Next tick retries the remaining 5 assignments cleanly with zero duplicates.
	res2, err := svc.RunAutoRemindOnce(context.Background())
	if err != nil {
		t.Fatalf("retry RunAutoRemindOnce failed: %v", err)
	}
	if res2.ClaimedAssignments != 5 || res2.RemindedStudents != 5 || res2.RemindedParents != 5 {
		t.Fatalf("expected 5 claimed on retry, got %+v", res2)
	}
	if len(store.reminded) != 30 || len(store.committedNotifs) != 60 {
		t.Fatalf("expected all 30 reminded & 60 notifications after retry, got reminded=%d notifs=%d", len(store.reminded), len(store.committedNotifs))
	}
}

func TestRunAutoRemindOnce_ConcurrentSkipLockedNoDuplicates(t *testing.T) {
	store := newFakeAutoRemindStore()
	const totalAssignments = 40
	for i := range totalAssignments {
		store.candidates = append(store.candidates, repository.AutoRemindCandidate{
			ID:                   fmt.Sprintf("asg_conc_%02d", i),
			ClassID:              "cls_1",
			SchoolID:             "sch_1",
			TitleZh:              fmt.Sprintf("并发作业%d", i),
			TargetStudentIDsJSON: "[]",
		})
	}
	store.enrolledByClass["cls_1"] = []string{"stu_1"}
	store.studentNamesByID["stu_1"] = repository.StudentDisplayName{Zh: "学生一", En: "Student One"}
	store.parentLinksByStudent["stu_1"] = []string{"par_1"}
	store.dispatchDelay = 10 * time.Millisecond

	svc := &AssignmentService{autoRemindTxRunner: store.RunTx}
	const workers = 4
	var wg sync.WaitGroup
	var totalClaimed, totalRemStu, totalRemPar atomic.Int64
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, err := svc.RunAutoRemindOnce(context.Background())
			if err != nil {
				t.Errorf("concurrent RunAutoRemindOnce failed: %v", err)
				return
			}
			totalClaimed.Add(int64(r.ClaimedAssignments))
			totalRemStu.Add(int64(r.RemindedStudents))
			totalRemPar.Add(int64(r.RemindedParents))
		}()
	}
	wg.Wait()

	if totalClaimed.Load() != totalAssignments || totalRemStu.Load() != totalAssignments || totalRemPar.Load() != totalAssignments {
		t.Fatalf("expected strictly %d claimed/stu/par across %d workers, got claimed=%d stu=%d par=%d",
			totalAssignments, workers, totalClaimed.Load(), totalRemStu.Load(), totalRemPar.Load())
	}
	if len(store.committedNotifs) != totalAssignments*2 {
		t.Fatalf("expected %d unique notifications, got %d", totalAssignments*2, len(store.committedNotifs))
	}
}

type autoRemindQueryTracer struct {
	count atomic.Int64
}

func (tr *autoRemindQueryTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	tr.count.Add(1)
	return ctx
}

func (tr *autoRemindQueryTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {
}

func TestRunAutoRemindOnce_PostgresBatchQueryBoundAndRollbackRetry(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL auto-remind batch & rollback test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_w17e_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	defer func() {
		cctx, ccancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer ccancel()
		_, _ = adminPool.Exec(cctx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	}()

	tracer := &autoRemindQueryTracer{}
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
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	classRepo := repository.NewClassRepository(pool)
	asgRepo := repository.NewAssignmentRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	classSvc := NewClassService(classRepo)
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)

	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_triedu_01", Role: "teacher", DisplayName: "Lin Mei"}
	stu1 := &auth.AuthUser{ID: "usr_w17e_stu1", SchoolID: "sch_triedu_01", Role: "student", DisplayName: "张一"}
	par1 := &auth.AuthUser{ID: "usr_w17e_par1", SchoolID: "sch_triedu_01", Role: "parent", DisplayName: "张家长"}
	for _, u := range []*auth.AuthUser{stu1, par1} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES ($1, $2, $3, $4, $4, $5)`,
			u.ID, u.SchoolID, u.ID+"@test.trieduos.edu", u.DisplayName, u.Role,
		); err != nil {
			t.Fatalf("insert user %s: %v", u.ID, err)
		}
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary) VALUES ($1, $2, $3, 'mother', 1)`,
		auth.NewID("psl", 8), par1.ID, stu1.ID,
	); err != nil {
		t.Fatalf("link parent: %v", err)
	}

	cls, _, err := classSvc.CreateClass(ctx, teacher, CreateClassInput{
		ClassName: "W17E 批量催交测试班", GradeLevel: 8, Stage: "middle", Subject: "数学",
	})
	if err != nil {
		t.Fatalf("CreateClass failed: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`,
		auth.NewID("enr", 8), cls.ID, stu1.ID,
	); err != nil {
		t.Fatalf("enroll stu1: %v", err)
	}

	const numAssignments = 15
	autoMin := 120
	dueSoon := time.Now().UTC().Add(30 * time.Minute).Format(time.RFC3339)
	for i := range numAssignments {
		if _, _, err := asgSvc.CreateClassAssignment(ctx, teacher, cls.ID, CreateAssignmentInput{
			TitleZh:                 fmt.Sprintf("W17E 临期作业 %d", i),
			DueAt:                   dueSoon,
			MaxScore:                100,
			Status:                  "published",
			AutoRemindBeforeMinutes: &autoMin,
		}); err != nil {
			t.Fatalf("create assignment %d: %v", i, err)
		}
	}

	// Verify canceled context fails cleanly without marking auto_reminded_at.
	canceledCtx, cancelNow := context.WithCancel(ctx)
	cancelNow()
	if _, err := asgSvc.RunAutoRemindOnce(canceledCtx); err == nil {
		t.Fatalf("expected error on canceled context")
	}
	var remindedCount int
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM assignments WHERE class_id = $1 AND auto_reminded_at IS NOT NULL`, cls.ID).Scan(&remindedCount)
	if remindedCount != 0 {
		t.Fatalf("expected 0 auto_reminded_at set after canceled context, got %d", remindedCount)
	}

	// Now run normally and verify constant-bounded query count (<= 15 queries vs 6*15=90+ before).
	tracer.count.Store(0)
	res, err := asgSvc.RunAutoRemindOnce(ctx)
	if err != nil {
		t.Fatalf("RunAutoRemindOnce failed: %v", err)
	}
	queries := tracer.count.Load()
	if res.ClaimedAssignments != numAssignments || res.RemindedStudents != numAssignments || res.RemindedParents != numAssignments {
		t.Fatalf("expected %d claimed/stu/par, got %+v", numAssignments, res)
	}
	if queries > 15 {
		t.Fatalf("expected constant-bounded SQL queries (<=15) for %d assignments, got %d", numAssignments, queries)
	}
}

func TestValidateTargetScope(t *testing.T) {
	// Legacy callers omitting targetScope remain backward-compatible with empty arrays
	if scope, err := validateTargetScope("", 0, 0); err != nil || scope != "" {
		t.Fatalf("omitted targetScope should allow legacy empty arrays, got scope=%q err=%v", scope, err)
	}
	if scope, err := validateTargetScope("all", 0, 0); err != nil || scope != "all" {
		t.Fatalf("targetScope=all should succeed, got scope=%q err=%v", scope, err)
	}
	if scope, err := validateTargetScope("groups", 1, 0); err != nil || scope != "groups" {
		t.Fatalf("targetScope=groups with groupCount=1 should succeed, got scope=%q err=%v", scope, err)
	}
	if scope, err := validateTargetScope("students", 0, 2); err != nil || scope != "students" {
		t.Fatalf("targetScope=students with studentCount=2 should succeed, got scope=%q err=%v", scope, err)
	}

	// Non-all scopes with empty targets must return 400 VALIDATION_ERROR
	for _, tc := range []struct {
		name     string
		scope    string
		groups   int
		students int
	}{
		{"empty groups", "groups", 0, 0},
		{"empty students", "students", 0, 0},
		{"groups scope but only students provided", "groups", 0, 2},
		{"students scope but only groups provided", "students", 1, 0},
		{"unknown scope", "invalid_scope", 1, 1},
	} {
		_, err := validateTargetScope(tc.scope, tc.groups, tc.students)
		var apiErr *apierror.AppError
		if !errors.As(err, &apiErr) || apiErr.Status != http.StatusBadRequest || apiErr.Code != "VALIDATION_ERROR" {
			t.Fatalf("%s: expected 400 VALIDATION_ERROR, got %v", tc.name, err)
		}
	}
}

func TestComputeGradebookTargetedMatrix(t *testing.T) {
	// 10 students in class; 1 targeted assignment for 2 students (s1, s2), only s1 submitted & graded 80/100
	students := make([]repository.ClassStudentSummary, 10)
	for i := range 10 {
		id := fmt.Sprintf("stu_%02d", i+1)
		students[i] = repository.ClassStudentSummary{
			StudentID:     id,
			DisplayName:   fmt.Sprintf("学生%02d", i+1),
			DisplayNameEn: fmt.Sprintf("Student %02d", i+1),
		}
	}
	asgList := []gradebookAssignmentCol{
		{
			ID:        "asg_targeted",
			TitleZh:   "定向补弱",
			TitleEn:   "Targeted Drill",
			Type:      "homework",
			MaxScore:  100,
			Status:    "published",
			TargetSet: parseTargetStudentIDSet(`["stu_01","stu_02"]`),
		},
	}
	score80 := 80.0
	subMatrix := map[string]map[string]gradebookCellData{
		"stu_01": {
			"asg_targeted": {
				SubmissionID: "sub_1",
				Status:       "graded",
				Score:        &score80,
			},
		},
	}

	res := computeGradebookTargetedMatrix(students, asgList, subMatrix, false, nil, "normalize")

	// Assignment completion rate denominator must be 2 (not 10): 1/2 = 50%
	if asgList[0].TargetStudentCount != 2 || asgList[0].SubmittedCount != 1 || asgList[0].CompletionRate != 50 {
		t.Fatalf("unexpected targeted assignment stats: %+v", asgList[0])
	}
	if res.totalExpectedCells != 2 || res.totalSubmittedCell != 1 {
		t.Fatalf("expected totalExpectedCells=2 totalSubmitted=1, got expected=%d submitted=%d", res.totalExpectedCells, res.totalSubmittedCell)
	}

	// Verify s1 (target, submitted), s2 (target, pending), s3..s10 (not_assigned, 0% safe without div-by-zero)
	for _, row := range res.studentRows {
		sid := row["studentId"].(string)
		scores := row["scores"].(map[string]any)
		switch sid {
		case "stu_01":
			if row["totalAssignments"] != 1 || row["submittedCount"] != 1 || row["completionRate"] != 100.0 {
				t.Fatalf("unexpected stu_01 row: %+v", row)
			}
			avg := row["averageScore"].(*float64)
			if avg == nil || *avg != 80 {
				t.Fatalf("expected stu_01 averageScore=80, got %v", avg)
			}
		case "stu_02":
			cell := scores["asg_targeted"].(map[string]any)
			if cell["status"] != "pending" {
				t.Fatalf("expected stu_02 cell status=pending, got %+v", cell)
			}
			if row["totalAssignments"] != 1 || row["completionRate"] != 0.0 {
				t.Fatalf("unexpected stu_02 row: %+v", row)
			}
		default:
			cell := scores["asg_targeted"].(map[string]any)
			if cell["status"] != "not_assigned" || cell["score"] != nil {
				t.Fatalf("expected %s cell status=not_assigned, got %+v", sid, cell)
			}
			if row["totalAssignments"] != 0 || row["completionRate"] != 0.0 {
				t.Fatalf("expected %s totalAssignments=0 completionRate=0, got total=%v rate=%v", sid, row["totalAssignments"], row["completionRate"])
			}
			if row["averageScore"].(*float64) != nil {
				t.Fatalf("expected %s averageScore=nil, got %v", sid, row["averageScore"])
			}
		}
	}
}

