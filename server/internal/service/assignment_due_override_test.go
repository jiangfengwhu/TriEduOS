package service

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestResolveEffectiveDueDate(t *testing.T) {
	globalDue := time.Date(2027, 3, 10, 14, 0, 0, 0, time.UTC)
	extDue := globalDue.Add(48 * time.Hour)

	noOv := ResolveEffectiveDueDate(globalDue, nil)
	if noOv.IsExtended || !noOv.EffectiveDueAt.Equal(globalDue) || !noOv.OriginalDueAt.Equal(globalDue) {
		t.Fatalf("expected global due without override, got %+v", noOv)
	}

	ov := &repository.AssignmentDueOverrideRecord{
		AssignmentID:     "asg_1",
		StudentUserID:    "stu_1",
		ExtendedDueAt:    extDue,
		WaiveLatePenalty: true,
		Reason:           "病假延期",
		GrantedBy:        "tch_1",
		UpdatedAt:        globalDue,
	}
	withOv := ResolveEffectiveDueDate(globalDue, ov)
	if !withOv.IsExtended || !withOv.EffectiveDueAt.Equal(extDue) || !withOv.OriginalDueAt.Equal(globalDue) {
		t.Fatalf("expected extended due with override, got %+v", withOv)
	}
	if !withOv.WaiveLatePenalty || withOv.Reason != "病假延期" {
		t.Fatalf("expected waiveLatePenalty=true and reason preserved, got %+v", withOv)
	}
}

func TestLateSubmissionPolicyAndPenaltyWithStudentExtension(t *testing.T) {
	globalDue := time.Date(2027, 3, 10, 14, 0, 0, 0, time.UTC)
	extDue := globalDue.Add(48 * time.Hour)
	submitDuringExt := globalDue.Add(12 * time.Hour)
	submitAfterExt := extDue.Add(2 * time.Hour)

	effExtended := ResolveEffectiveDueDate(globalDue, &repository.AssignmentDueOverrideRecord{
		ExtendedDueAt:    extDue,
		WaiveLatePenalty: true,
		Reason:           "竞赛请假",
	})
	effNone := ResolveEffectiveDueDate(globalDue, nil)

	// 1. Block policy: extended student allowed & on-time; non-extended student blocked
	blockRec := repository.AssignmentRecord{
		ID:         "asg_block",
		DueAt:      globalDue,
		Status:     "published",
		LatePolicy: "block",
	}
	if isLate, err := evaluateLateSubmissionPolicyForStudent(blockRec, effExtended, submitDuringExt); err != nil || isLate {
		t.Fatalf("extended student should submit on-time under block policy, got isLate=%v err=%v", isLate, err)
	}
	if _, err := evaluateLateSubmissionPolicyForStudent(blockRec, effNone, submitDuringExt); err == nil {
		t.Fatalf("non-extended student must be blocked after global dueAt")
	}
	if _, err := evaluateLateSubmissionPolicyForStudent(blockRec, effExtended, submitAfterExt); err == nil {
		t.Fatalf("extended student submitting after personal extendedDueAt must be blocked")
	}

	// 2. Deduct policy: extended student on-time & 0 penalty; non-extended student penalized
	deductRec := repository.AssignmentRecord{
		ID:                "asg_deduct",
		DueAt:             globalDue,
		Status:            "published",
		LatePolicy:        "deduct",
		LateDeductPercent: 20,
	}
	isLateExt, err := evaluateLateSubmissionPolicyForStudent(deductRec, effExtended, submitDuringExt)
	if err != nil || isLateExt {
		t.Fatalf("extended student should be on-time under deduct policy, got isLate=%v err=%v", isLateExt, err)
	}
	scoreExt, penExt := computeLatePenaltyForStudent(90, deductRec, isLateExt, effExtended)
	if scoreExt != 90 || penExt != 0 {
		t.Fatalf("expected 90/0 penalty for extended student, got %v/%v", scoreExt, penExt)
	}

	isLateOther, err := evaluateLateSubmissionPolicyForStudent(deductRec, effNone, submitDuringExt)
	if err != nil || !isLateOther {
		t.Fatalf("non-extended student should be marked late under deduct policy, got isLate=%v err=%v", isLateOther, err)
	}
	scoreOther, penOther := computeLatePenaltyForStudent(90, deductRec, isLateOther, effNone)
	if scoreOther != 72 || penOther != 18 {
		t.Fatalf("expected 72/18 penalty for non-extended student, got %v/%v", scoreOther, penOther)
	}

	// 3. Extension with waiveLatePenalty=false: allowed past block/global due, but marked late for deduct
	effNoWaive := ResolveEffectiveDueDate(globalDue, &repository.AssignmentDueOverrideRecord{
		ExtendedDueAt:    extDue,
		WaiveLatePenalty: false,
		Reason:           "补交窗口",
	})
	isLateNoWaive, err := evaluateLateSubmissionPolicyForStudent(blockRec, effNoWaive, submitDuringExt)
	if err != nil || !isLateNoWaive {
		t.Fatalf("waiveLatePenalty=false should allow submit past block but mark late, got isLate=%v err=%v", isLateNoWaive, err)
	}

	// 4. Start & Unsubmit policies honor student extension
	if err := validateStartAttemptPolicyWithDue(blockRec, effExtended, submitDuringExt); err != nil {
		t.Fatalf("extended student should be allowed to start attempt during extension, got %v", err)
	}
	if err := validateStartAttemptPolicyWithDue(blockRec, effNone, submitDuringExt); err == nil {
		t.Fatalf("non-extended student should be blocked from starting attempt after dueAt")
	}
	if err := validateUnsubmitPolicyWithDue(blockRec, effExtended, "submitted", nil, submitDuringExt); err != nil {
		t.Fatalf("extended student should be allowed to unsubmit during extension, got %v", err)
	}
	if err := validateUnsubmitPolicyWithDue(blockRec, effNone, "submitted", nil, submitDuringExt); err == nil {
		t.Fatalf("non-extended student should be blocked from unsubmitting after dueAt")
	}
}

func TestValidateExtensionDeadline(t *testing.T) {
	publishAt := time.Date(2027, 3, 1, 8, 0, 0, 0, time.UTC)
	globalDue := time.Date(2027, 3, 10, 14, 0, 0, 0, time.UTC)
	rec := repository.AssignmentRecord{
		ID:        "asg_val",
		PublishAt: &publishAt,
		DueAt:     globalDue,
	}

	assertAPIErrorCode(t, validateExtensionDeadline(rec, publishAt.Add(-time.Hour), false), http.StatusBadRequest, "VALIDATION_ERROR")
	assertAPIErrorCode(t, validateExtensionDeadline(rec, publishAt.Add(-time.Hour), true), http.StatusBadRequest, "VALIDATION_ERROR")
	assertAPIErrorCode(t, validateExtensionDeadline(rec, globalDue, false), http.StatusBadRequest, "VALIDATION_ERROR")
	assertAPIErrorCode(t, validateExtensionDeadline(rec, globalDue.Add(-time.Hour), false), http.StatusBadRequest, "VALIDATION_ERROR")

	// Legal correction earlier than dueAt is permitted when explicitly flagged, as long as after publishAt
	if err := validateExtensionDeadline(rec, globalDue.Add(-2*time.Hour), true); err != nil {
		t.Fatalf("expected legal correction after publishAt to pass, got %v", err)
	}
	if err := validateExtensionDeadline(rec, globalDue.Add(24*time.Hour), false); err != nil {
		t.Fatalf("expected valid extension after dueAt to pass, got %v", err)
	}
}

func TestRecalculateLateSubmissionDecision(t *testing.T) {
	submittedAt := time.Date(2027, 3, 11, 10, 0, 0, 0, time.UTC)
	extendedDue := time.Date(2027, 3, 12, 14, 0, 0, 0, time.UTC)

	// Case 1: Auto-graded late submission with penalty -> restore score & clear late
	gradedScore := 80.0
	res1 := recalculateLateSubmissionDecision(&submittedAt, true, "graded", &gradedScore, 20.0, 100, extendedDue, true)
	if !res1.ShouldUpdate || res1.NextIsLate || res1.NextStatus != "graded" || res1.NextLatePenalty != 0 || res1.NextScore == nil || *res1.NextScore != 100 {
		t.Fatalf("expected restored graded score 100 and isLate=false, got %+v", res1)
	}

	// Case 2: Un-graded late submission -> restore status to "submitted" and clear isLate
	res2 := recalculateLateSubmissionDecision(&submittedAt, true, "late", nil, 0, 100, extendedDue, true)
	if !res2.ShouldUpdate || res2.NextIsLate || res2.NextStatus != "submitted" {
		t.Fatalf("expected late status restored to submitted, got %+v", res2)
	}

	// Case 3: Submission after extendedDue -> should NOT recalculate
	lateAfterExt := extendedDue.Add(time.Hour)
	res3 := recalculateLateSubmissionDecision(&lateAfterExt, true, "late", &gradedScore, 20.0, 100, extendedDue, true)
	if res3.ShouldUpdate {
		t.Fatalf("expected no recalculation when submittedAt > extendedDueAt, got %+v", res3)
	}
}

func TestGradebookMatrixSingleColumnWithDueOverrides(t *testing.T) {
	globalDue := time.Date(2027, 3, 10, 14, 0, 0, 0, time.UTC)
	extDue := globalDue.Add(48 * time.Hour)
	now := globalDue.Add(6 * time.Hour) // Past globalDue, before extDue

	students := []repository.ClassStudentSummary{
		{StudentID: "stu_ext", DisplayName: "张小明"},
		{StudentID: "stu_reg", DisplayName: "李小红"},
	}
	asgList := []gradebookAssignmentCol{
		{
			ID:       "asg_1",
			TitleZh:  "第三章综合练习",
			Type:     "homework",
			MaxScore: 100,
			DueAt:    repository.FormatISO(globalDue),
			Status:   "published",
		},
	}
	subMatrix := map[string]map[string]gradebookCellData{}
	overrideMatrix := map[string]map[string]repository.AssignmentDueOverrideRecord{
		"stu_ext": {
			"asg_1": {
				ID:               "ado_1",
				AssignmentID:     "asg_1",
				StudentUserID:    "stu_ext",
				ExtendedDueAt:    extDue,
				WaiveLatePenalty: true,
				Reason:           "病假延期",
			},
		},
	}

	res := computeGradebookTargetedMatrixWithOverrides(
		students, asgList, subMatrix, overrideMatrix, now,
		false, nil, "normalize", nil,
	)
	if len(asgList) != 1 || asgList[0].ExtendedCount != 1 {
		t.Fatalf("expected single assignment column with extendedCount=1, got len=%d extendedCount=%d", len(asgList), asgList[0].ExtendedCount)
	}

	extScores := res.studentRows[0]["scores"].(map[string]any)
	extCell := extScores["asg_1"].(map[string]any)
	if extCell["isExtended"] != true {
		t.Fatalf("expected stu_ext cell to have isExtended=true, got %+v", extCell)
	}
	if extCell["isOverdue"] == true {
		t.Fatalf("expected stu_ext cell NOT overdue during personal extension, got %+v", extCell)
	}
	if extCell["effectiveDueAt"] != repository.FormatISO(extDue) {
		t.Fatalf("expected effectiveDueAt=%s, got %+v", repository.FormatISO(extDue), extCell["effectiveDueAt"])
	}

	regScores := res.studentRows[1]["scores"].(map[string]any)
	regCell := regScores["asg_1"].(map[string]any)
	if regCell["isExtended"] == true {
		t.Fatalf("expected stu_reg cell NOT extended, got %+v", regCell)
	}
	if regCell["isOverdue"] != true {
		t.Fatalf("expected stu_reg cell to be overdue after global dueAt, got %+v", regCell)
	}
}

func TestBuildStudentAssignmentItemIncludesExtensionFields(t *testing.T) {
	globalDue := time.Date(2027, 3, 10, 14, 0, 0, 0, time.UTC)
	extDue := globalDue.Add(48 * time.Hour)
	svc := &AssignmentService{}
	student := &auth.AuthUser{ID: "stu_1", Role: "student"}

	item := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
		Assignment: repository.AssignmentRecord{
			ID:     "asg_1",
			DueAt:  globalDue,
			Status: "published",
		},
		Student: student,
		DueOverride: &repository.AssignmentDueOverrideRecord{
			AssignmentID:     "asg_1",
			StudentUserID:    "stu_1",
			ExtendedDueAt:    extDue,
			WaiveLatePenalty: true,
			Reason:           "病假两天",
		},
		Now: globalDue.Add(time.Hour),
	})

	if item["isExtended"] != true {
		t.Fatalf("expected isExtended=true, got %+v", item["isExtended"])
	}
	if item["effectiveDueAt"] != repository.FormatISO(extDue) || item["dueAt"] != repository.FormatISO(extDue) {
		t.Fatalf("expected dueAt & effectiveDueAt to match extended due, got dueAt=%v effectiveDueAt=%v", item["dueAt"], item["effectiveDueAt"])
	}
	if item["originalDueAt"] != repository.FormatISO(globalDue) {
		t.Fatalf("expected originalDueAt=%s, got %v", repository.FormatISO(globalDue), item["originalDueAt"])
	}
	if item["extensionReason"] != "病假两天" {
		t.Fatalf("expected extensionReason preserved, got %v", item["extensionReason"])
	}
}

func TestUpsertAssignmentDueOverrides_ParentNotifyAndRemindSkipsActiveExtensions_PG(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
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

	suffix := fmt.Sprintf("ext_sync_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	teacherID := "usr_t_" + suffix
	stuActiveID := "usr_sa_" + suffix
	stuNoParentID := "usr_snp_" + suffix
	stuExpiredID := "usr_se_" + suffix
	parentID := "usr_p_" + suffix
	classID := "cls_" + suffix
	courseID := "crs_" + suffix
	asgID := "asg_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM notifications WHERE user_id = ANY($1)`, []string{stuActiveID, stuNoParentID, stuExpiredID, parentID})
		_, _ = pool.Exec(cCtx, `DELETE FROM assignment_due_overrides WHERE assignment_id = $1`, asgID)
		_, _ = pool.Exec(cCtx, `DELETE FROM parent_student_links WHERE student_user_id = $1`, stuActiveID)
		_, _ = pool.Exec(cCtx, `DELETE FROM assignments WHERE id = $1`, asgID)
		_, _ = pool.Exec(cCtx, `DELETE FROM subjects_courses WHERE id = $1`, courseID)
		_, _ = pool.Exec(cCtx, `DELETE FROM class_enrollments WHERE class_id = $1`, classID)
		_, _ = pool.Exec(cCtx, `DELETE FROM grades_classes WHERE id = $1`, classID)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE id = ANY($1)`, []string{teacherID, stuActiveID, stuNoParentID, stuExpiredID, parentID})
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '延期协同测试校', 'Ext Sync School')`, schoolID, "code_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	for _, u := range []struct{ id, role, name string }{
		{teacherID, "teacher", "延期测试老师"},
		{stuActiveID, "student", "有效延期学生"},
		{stuNoParentID, "student", "无家长延期学生"},
		{stuExpiredID, "student", "延期已过期学生"},
		{parentID, "parent", "有效延期学生家长"},
	} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES ($1, $2, $3, $4, $4, $5)`,
			u.id, schoolID, u.id+"@test.edu", u.name, u.role,
		); err != nil {
			t.Fatalf("insert user %s: %v", u.id, err)
		}
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'father')`,
		"psl_"+suffix, parentID, stuActiveID,
	); err != nil {
		t.Fatalf("insert parent link: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '八年级三班', 'Grade 8 Class 3', '数学', '2025-2026', $3)`,
		classID, schoolID, teacherID,
	); err != nil {
		t.Fatalf("insert class: %v", err)
	}
	for idx, sid := range []string{stuActiveID, stuNoParentID, stuExpiredID} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`,
			fmt.Sprintf("ce_%d_%s", idx, suffix), classID, sid,
		); err != nil {
			t.Fatalf("insert enrollment %s: %v", sid, err)
		}
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
		 VALUES ($1, $2, $3, $4, $5, '数学', 'Math', 'middle')`,
		courseID, schoolID, classID, teacherID, "MATH_EXT_"+suffix,
	); err != nil {
		t.Fatalf("insert course: %v", err)
	}

	now := time.Now().UTC()
	pastDue := now.Add(-6 * time.Hour)
	if _, err := pool.Exec(ctx,
		`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, assignment_type, due_at, max_score, status)
		 VALUES ($1, $2, $3, $4, '延期催交协同作业', 'Extension Sync Homework', 'homework', $5, 100, 'published')`,
		asgID, courseID, classID, teacherID, pastDue,
	); err != nil {
		t.Fatalf("insert assignment: %v", err)
	}

	asgRepo := repository.NewAssignmentRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	svc := NewAssignmentService(asgRepo, classRepo, nil, nil)
	teacher := &auth.AuthUser{ID: teacherID, SchoolID: schoolID, Role: "teacher"}

	// 1. 为 stuActiveID（已绑家长）和 stuNoParentID（未绑家长）授予未来 24h 有效延期
	waiveTrue := true
	if _, err := svc.UpsertAssignmentExtensions(ctx, teacher, asgID, UpsertAssignmentExtensionsInput{
		StudentIDs:       []string{stuActiveID, stuNoParentID},
		ExtendedDueAt:    now.Add(24 * time.Hour).Format(time.RFC3339),
		WaiveLatePenalty: &waiveTrue,
		Reason:           "请假补交",
	}); err != nil {
		t.Fatalf("UpsertAssignmentExtensions failed: %v", err)
	}

	// 验证学生端与已绑定家长均收到 info 级延期通知，且未绑定家长时不报错
	var parExtNotifCount int
	var parTitle, parSeverity, parTargetView string
	if err := pool.QueryRow(ctx,
		`SELECT COUNT(*), COALESCE(MAX(title), ''), COALESCE(MAX(severity), ''), COALESCE(MAX(target_view), '')
		 FROM notifications
		 WHERE target_entity_id = $1 AND user_id = $2 AND role = 'parent' AND category = 'assignment' AND child_student_id = $3`,
		asgID, parentID, stuActiveID,
	).Scan(&parExtNotifCount, &parTitle, &parSeverity, &parTargetView); err != nil {
		t.Fatalf("query parent extension notification: %v", err)
	}
	if parExtNotifCount != 1 || parSeverity != "info" || parTargetView != "overview" || !strings.Contains(parTitle, "家校同步") {
		t.Fatalf("期望已绑定家长收到 1 条低焦虑延期通知，实际 count=%d severity=%s targetView=%s title=%q",
			parExtNotifCount, parSeverity, parTargetView, parTitle)
	}

	// 2. 为 stuExpiredID 写入一条已过期的延期（extended_due_at <= NOW()）
	if _, err := pool.Exec(ctx,
		`INSERT INTO assignment_due_overrides (id, assignment_id, student_user_id, extended_due_at, waive_late_penalty, reason, granted_by)
		 VALUES ($1, $2, $3, $4, TRUE, '过期延期', $5)`,
		"ado_exp_"+suffix, asgID, stuExpiredID, now.Add(-1*time.Hour), teacherID,
	); err != nil {
		t.Fatalf("insert expired override: %v", err)
	}

	// 3. 调用 RemindMissingStudents：应跳过 2 位有效延期学生（skippedExtendedCount=2），仅提醒 1 位过期延期学生
	remRes, err := svc.RemindMissingStudents(ctx, teacher, asgID, nil)
	if err != nil {
		t.Fatalf("RemindMissingStudents failed: %v", err)
	}
	if remRes["skippedExtendedCount"] != 2 {
		t.Fatalf("期望 skippedExtendedCount=2，实际 %+v", remRes)
	}
	if remRes["remindedStudents"] != 1 {
		t.Fatalf("期望仅提醒 1 位延期已过期学生，实际 %+v", remRes)
	}
	remindedIDs, _ := remRes["remindedStudentIds"].([]string)
	if len(remindedIDs) != 1 || remindedIDs[0] != stuExpiredID {
		t.Fatalf("期望 remindedStudentIds=[%s]，实际 %+v", stuExpiredID, remindedIDs)
	}

	// 确认有效延期学生的家长未收到 warning 催交预警
	var parWarnCount int
	_ = pool.QueryRow(ctx,
		`SELECT COUNT(*) FROM notifications
		 WHERE target_entity_id = $1 AND user_id = $2 AND role = 'parent' AND severity = 'warning'`,
		asgID, parentID,
	).Scan(&parWarnCount)
	if parWarnCount != 0 {
		t.Fatalf("有效延期学生的家长不应收到催交 warning 通知，实际 %d", parWarnCount)
	}
}
