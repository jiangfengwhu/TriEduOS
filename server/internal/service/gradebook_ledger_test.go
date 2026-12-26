package service

import (
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestGradebookExcusedExclusionFromDenominators(t *testing.T) {
	students := []repository.ClassStudentSummary{
		{StudentID: "stu_a", DisplayName: "张三", DisplayNameEn: "Zhang San", Email: "a@school.test"},
		{StudentID: "stu_b", DisplayName: "李四", DisplayNameEn: "Li Si", Email: "b@school.test"},
	}
	asgList := []gradebookAssignmentCol{
		{ID: "asg_1", TitleZh: "测验1", TitleEn: "Quiz 1", Type: "quiz", MaxScore: 100, Status: "published"},
		{ID: "asg_2", TitleZh: "测验2", TitleEn: "Quiz 2", Type: "quiz", MaxScore: 100, Status: "published"},
	}

	s90 := 90.0
	s80 := 80.0
	s70 := 70.0
	note := "病假免评"
	subMatrix := map[string]map[string]gradebookCellData{
		"stu_a": {
			"asg_1": {SubmissionID: "sub_a1", Status: "graded", Score: &s90},
			"asg_2": {SubmissionID: "sub_a2", Status: "excused", Score: nil, GradeNote: &note, IsOfflineEntry: true},
		},
		"stu_b": {
			"asg_1": {SubmissionID: "sub_b1", Status: "graded", Score: &s80},
			"asg_2": {SubmissionID: "sub_b2", Status: "graded", Score: &s70},
		},
	}

	res := computeGradebookTargetedMatrixWithRules(students, asgList, subMatrix, false, nil, "normalize", nil)

	// Assignment 2 has stu_a excused, so TargetStudentCount must be 1 (only stu_b), ExcusedCount=1, CompletionRate=100, AverageScore=70
	if asgList[1].TargetStudentCount != 1 || asgList[1].ExcusedCount != 1 || asgList[1].SubmittedCount != 1 || asgList[1].CompletionRate != 100 {
		t.Fatalf("expected asg_2 target=1 excused=1 submitted=1 rate=100, got %+v", asgList[1])
	}
	if asgList[1].AverageScore == nil || *asgList[1].AverageScore != 70 {
		t.Fatalf("expected asg_2 averageScore=70, got %v", asgList[1].AverageScore)
	}
	// Total expected cells: asg_1(2) + asg_2(1) = 3; submitted = 3
	if res.totalExpectedCells != 3 || res.totalSubmittedCell != 3 {
		t.Fatalf("expected totalExpectedCells=3 totalSubmitted=3, got expected=%d submitted=%d", res.totalExpectedCells, res.totalSubmittedCell)
	}

	for _, row := range res.studentRows {
		sid := row["studentId"].(string)
		switch sid {
		case "stu_a":
			// stu_a has 1 excused out of 2 assignments => totalAssignments=1, submittedCount=1, completionRate=100, avg=90
			if row["totalAssignments"] != 1 || row["submittedCount"] != 1 || row["excusedCount"] != 1 || row["completionRate"] != 100.0 {
				t.Fatalf("unexpected stu_a completion metrics: %+v", row)
			}
			avg := row["averageScore"].(*float64)
			if avg == nil || *avg != 90.0 {
				t.Fatalf("expected stu_a averageScore=90.0 (excused excluded), got %v", avg)
			}
			catAvgs := row["categoryAverages"].(map[string]float64)
			if catAvgs["quiz"] != 90.0 {
				t.Fatalf("expected stu_a quiz avg=90.0, got %+v", catAvgs)
			}
		case "stu_b":
			if row["totalAssignments"] != 2 || row["submittedCount"] != 2 || row["excusedCount"] != 0 || row["completionRate"] != 100.0 {
				t.Fatalf("unexpected stu_b completion metrics: %+v", row)
			}
			avg := row["averageScore"].(*float64)
			if avg == nil || *avg != 75.0 {
				t.Fatalf("expected stu_b averageScore=75.0, got %v", avg)
			}
		}
	}
}

func TestDropLowestRulesValidationAndBoundaryProtection(t *testing.T) {
	// Validation: reject negative or unknown category
	if err := ValidateDropLowestRules(map[string]int{"quiz": -1}); err == nil {
		t.Fatalf("expected error for negative drop lowest count")
	}
	if err := ValidateDropLowestRules(map[string]int{"unknown_cat": 1}); err == nil {
		t.Fatalf("expected error for unsupported category in dropLowestRules")
	}
	if err := ValidateDropLowestRules(map[string]int{"quiz": 1, "homework": 0}); err != nil {
		t.Fatalf("expected valid dropLowestRules to pass, got %v", err)
	}

	// Boundary protection on ComputeCategoryAverageWithDropLowest:
	// 1. 3 quizzes [50, 80, 100], drop 1 -> drops 50, avg = (80+100)/2 = 90
	avg, kept, dropped := ComputeCategoryAverageWithDropLowest([]float64{80, 50, 100}, 1)
	if avg != 90 || len(kept) != 2 || dropped != 1 {
		t.Fatalf("expected avg=90 len(kept)=2 dropped=1, got avg=%v kept=%v dropped=%d", avg, kept, dropped)
	}
	// 2. 1 quiz [70], drop 1 (len <= N) -> must keep original score without div-by-zero
	avg1, kept1, dropped1 := ComputeCategoryAverageWithDropLowest([]float64{70}, 1)
	if avg1 != 70 || len(kept1) != 1 || dropped1 != 0 {
		t.Fatalf("expected boundary protection avg=70 kept=[70] dropped=0, got avg=%v kept=%v dropped=%d", avg1, kept1, dropped1)
	}
	// 3. 2 quizzes [60, 80], drop 2 (len == N) -> must keep both (avg 70), not drop all
	avg2, kept2, dropped2 := ComputeCategoryAverageWithDropLowest([]float64{60, 80}, 2)
	if avg2 != 70 || len(kept2) != 2 || dropped2 != 0 {
		t.Fatalf("expected boundary protection avg=70 len(kept)=2 dropped=0, got avg=%v kept=%v dropped=%d", avg2, kept2, dropped2)
	}

	// End-to-end matrix aggregation with weights + dropLowestRules
	students := []repository.ClassStudentSummary{
		{StudentID: "stu_3quiz", DisplayName: "三测学生", DisplayNameEn: "Three Quiz"},
		{StudentID: "stu_1quiz", DisplayName: "一测学生", DisplayNameEn: "One Quiz"},
	}
	asgList := []gradebookAssignmentCol{
		{ID: "q1", TitleZh: "小测1", Type: "quiz", MaxScore: 100, Status: "published"},
		{ID: "q2", TitleZh: "小测2", Type: "quiz", MaxScore: 100, Status: "published"},
		{ID: "q3", TitleZh: "小测3", Type: "quiz", MaxScore: 100, Status: "published"},
		{ID: "hw1", TitleZh: "作业1", Type: "homework", MaxScore: 100, Status: "published"},
	}
	s50, s80, s100, s70, s90 := 50.0, 80.0, 100.0, 70.0, 90.0
	subMatrix := map[string]map[string]gradebookCellData{
		"stu_3quiz": {
			"q1":  {SubmissionID: "s1", Status: "graded", Score: &s50},
			"q2":  {SubmissionID: "s2", Status: "graded", Score: &s80},
			"q3":  {SubmissionID: "s3", Status: "graded", Score: &s100},
			"hw1": {SubmissionID: "s4", Status: "graded", Score: &s90},
		},
		"stu_1quiz": {
			"q1":  {SubmissionID: "s5", Status: "graded", Score: &s70},
			"hw1": {SubmissionID: "s6", Status: "graded", Score: &s90},
		},
	}
	weights := map[string]float64{"homework": 50, "quiz": 50, "midterm": 0, "final": 0, "participation": 0}
	dropRules := map[string]int{"quiz": 1}

	res := computeGradebookTargetedMatrixWithRules(students, asgList, subMatrix, true, weights, "normalize", dropRules)
	for _, row := range res.studentRows {
		sid := row["studentId"].(string)
		catAvgs := row["categoryAverages"].(map[string]float64)
		wAvg := row["weightedAverageScore"].(*float64)
		switch sid {
		case "stu_3quiz":
			// quiz drops 50 => avg(80,100)=90; homework=90 => weighted=90
			if catAvgs["quiz"] != 90.0 || wAvg == nil || *wAvg != 90.0 {
				t.Fatalf("expected stu_3quiz quiz=90 weighted=90, got catAvgs=%+v wAvg=%v", catAvgs, wAvg)
			}
		case "stu_1quiz":
			// only 1 quiz => keeps 70; homework=90 => weighted=(70+90)/2=80
			if catAvgs["quiz"] != 70.0 || wAvg == nil || *wAvg != 80.0 {
				t.Fatalf("expected stu_1quiz quiz=70 weighted=80, got catAvgs=%+v wAvg=%v", catAvgs, wAvg)
			}
		}
	}
}

func TestParseAndMatchGradebookCSV(t *testing.T) {
	students := []CSVStudentMatcherEntry{
		{StudentID: "stu_1", DisplayName: "张三", DisplayNameEn: "Zhang San", Email: "zs@school.test", StudentNo: "2026001"},
		{StudentID: "stu_2", DisplayName: "李四", DisplayNameEn: "Li Si", Email: "ls@school.test", StudentNo: "2026002"},
		{StudentID: "stu_3", DisplayName: "王五", DisplayNameEn: "Wang Wu", Email: "ww@school.test", StudentNo: "2026003"},
	}
	assignments := []CSVAssignmentMatcherEntry{
		{ID: "asg_mid", TitleZh: "期中考试", TitleEn: "Midterm Exam", MaxScore: 100},
		{ID: "asg_q1", TitleZh: "随堂测验1", TitleEn: "Quiz 1", MaxScore: 20},
	}

	rawCSV := "\uFEFF学号,学生,期中考试 (/100),随堂测验1 (/20),加权总评 (%),未知列\r\n" +
		"2026001,张三,92.5,18,92.5,foo\r\n" +
		",ls@school.test,EX,25,80,bar\r\n" +
		",王五,-5,免评,70,baz\r\n" +
		"999999,查无此人,88,15,88,qux\r\n"

	preview, err := ParseAndMatchGradebookCSV(rawCSV, students, assignments)
	if err != nil {
		t.Fatalf("ParseAndMatchGradebookCSV failed: %v", err)
	}
	if preview.TotalRows != 4 {
		t.Fatalf("expected TotalRows=4, got %d", preview.TotalRows)
	}
	if preview.MatchedStudents != 3 {
		t.Fatalf("expected MatchedStudents=3, got %d", preview.MatchedStudents)
	}
	if len(preview.UnmatchedStudents) != 1 || preview.UnmatchedStudents[0].Identifier != "999999 / 查无此人" {
		t.Fatalf("unexpected UnmatchedStudents: %+v", preview.UnmatchedStudents)
	}
	if len(preview.MatchedColumns) != 2 {
		t.Fatalf("expected 2 MatchedColumns, got %+v", preview.MatchedColumns)
	}
	if len(preview.UnmatchedColumns) != 1 || preview.UnmatchedColumns[0] != "未知列" {
		t.Fatalf("expected 1 UnmatchedColumn ('未知列'), got %+v", preview.UnmatchedColumns)
	}
	// Valid updates:
	// - stu_1: asg_mid=92.5, asg_q1=18
	// - stu_2: asg_mid=EX (asg_q1=25 > 20 => warning)
	// - stu_3: asg_q1=EX (asg_mid=-5 < 0 => warning)
	if preview.ValidCellCount != 4 {
		t.Fatalf("expected ValidCellCount=4, got %d", preview.ValidCellCount)
	}
	if preview.ExcusedCellCount != 2 {
		t.Fatalf("expected ExcusedCellCount=2, got %d", preview.ExcusedCellCount)
	}
	if len(preview.OutOfRangeWarnings) != 2 {
		t.Fatalf("expected 2 OutOfRangeWarnings, got %+v", preview.OutOfRangeWarnings)
	}
}

func TestGradebookLedger_PGIntegration(t *testing.T) {
	pool, ctx := setupTargetingTestPool(t)

	classRepo := repository.NewClassRepository(pool)
	asgRepo := repository.NewAssignmentRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	auditSvc := NewAuditService(repository.NewAuditRepository(pool))
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)
	asgSvc.SetAuditService(auditSvc)
	twRepo := repository.NewTeacherWorkflowRepository(pool)
	twSvc := NewTeacherWorkflowService(twRepo, asgRepo, classRepo, nil)

	// Load seeded teacher, class, and students from 0002_seed_demo_data.sql & 0003_auth_and_invites.sql (cls_mid_8a has seeded students and courses)
	var schoolID, teacherID, classID string
	if err := pool.QueryRow(ctx, `SELECT id, school_id, homeroom_teacher_id FROM grades_classes WHERE id = 'cls_mid_8a' AND homeroom_teacher_id IS NOT NULL LIMIT 1`).Scan(&classID, &schoolID, &teacherID); err != nil {
		t.Fatalf("load seeded class: %v", err)
	}
	teacher := &auth.AuthUser{ID: teacherID, SchoolID: schoolID, Role: "teacher"}
	otherTeacher := &auth.AuthUser{ID: "usr_unrelated_teacher", SchoolID: schoolID, Role: "teacher"}

	students, err := classRepo.ListClassStudents(ctx, classID)
	if err != nil || len(students) < 2 {
		t.Fatalf("need at least 2 students in seeded class, got %d (err=%v)", len(students), err)
	}
	stu1 := students[0]
	stu2 := students[1]

	// Create an overdue quiz assignment for ledger testing
	var courseID string
	if err := pool.QueryRow(ctx, `SELECT id FROM subjects_courses WHERE class_id = $1 LIMIT 1`, classID).Scan(&courseID); err != nil {
		t.Fatalf("load course: %v", err)
	}
	asgID := auth.NewID("asg", 10)
	duePast := time.Now().UTC().Add(-24 * time.Hour)
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO assignments (id, class_id, course_id, teacher_user_id, title_zh, title_en, assignment_type, max_score, due_at, status, questions_json, knowledge_points_json, target_student_ids_json)
		 VALUES ($1, $2, $3, $4, '线下纸质测验', 'Offline Paper Quiz', 'quiz', 100, $5, 'published', '[]', '[]', '[]')`,
		asgID, classID, courseID, teacherID, duePast,
	); err != nil {
		t.Fatalf("insert test assignment: %v", err)
	}

	// 1. Unauthorized teacher rejected
	s85 := 85.0
	if _, err := asgSvc.UpsertGradebookCell(ctx, otherTeacher, classID, asgID, stu1.StudentID, UpsertGradebookCellInput{Score: &s85}); err == nil {
		t.Fatalf("expected unauthorized teacher to be rejected")
	} else if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
		t.Fatalf("expected 403 FORBIDDEN for unrelated teacher, got %v", err)
	}

	// 2. Non-roster student rejected
	if _, err := asgSvc.UpsertGradebookCell(ctx, teacher, classID, asgID, "stu_not_in_roster", UpsertGradebookCellInput{Score: &s85}); err == nil {
		t.Fatalf("expected non-roster student to be rejected")
	} else if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
		t.Fatalf("expected 403 FORBIDDEN for non-roster student, got %v", err)
	}

	// 3. Idempotent blank-cell direct grading (creates offline submission without prior online submit)
	note := "线下批改"
	cellRes, err := asgSvc.UpsertGradebookCell(ctx, teacher, classID, asgID, stu1.StudentID, UpsertGradebookCellInput{
		Score:     &s85,
		GradeNote: &note,
	})
	if err != nil {
		t.Fatalf("UpsertGradebookCell (create) failed: %v", err)
	}
	if cellRes["status"] != "graded" || cellRes["isOfflineEntry"] != true {
		t.Fatalf("unexpected cell result: %+v", cellRes)
	}

	// 4. Mark stu2 as excused (EX)
	exFlag := true
	exNote := "病假免评"
	exRes, err := asgSvc.UpsertGradebookCell(ctx, teacher, classID, asgID, stu2.StudentID, UpsertGradebookCellInput{
		Excused:   &exFlag,
		GradeNote: &exNote,
	})
	if err != nil {
		t.Fatalf("UpsertGradebookCell (excused) failed: %v", err)
	}
	if exRes["status"] != "excused" || exRes["score"] != (*float64)(nil) {
		t.Fatalf("unexpected excused result: %+v", exRes)
	}

	// 5. Batch column zero_missing_overdue must skip stu1 (graded) and stu2 (excused)
	batchRes, err := asgSvc.BatchGradeAssignmentColumn(ctx, teacher, classID, asgID, BatchGradeAssignmentInput{
		Mode: BatchGradeModeZeroMissingOverdue,
	})
	if err != nil {
		t.Fatalf("BatchGradeAssignmentColumn failed: %v", err)
	}
	if batchRes["skippedGradedCount"].(int) < 1 || batchRes["skippedExcusedCount"].(int) < 1 {
		t.Fatalf("expected batch grade to skip graded and excused cells, got %+v", batchRes)
	}

	// Verify stu2 is still excused
	var stu2Status string
	if err := pool.QueryRow(ctx, `SELECT status FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`, asgID, stu2.StudentID).Scan(&stu2Status); err != nil || stu2Status != "excused" {
		t.Fatalf("expected stu2 to remain excused after batch grade, got status=%q err=%v", stu2Status, err)
	}

	// 6. CSV commit updates stu1 to 95, keeps stu2 excused (OverwriteExcused=false), ignores out-of-range
	csvBody := "学生,线下纸质测验 (/100)\n" + stu1.DisplayName + ",95\n" + stu2.DisplayName + ",88\n"
	commitRes, err := asgSvc.CommitGradebookCSVImport(ctx, teacher, classID, GradebookCSVImportInput{
		CSVContent:       csvBody,
		OverwriteExcused: false,
	})
	if err != nil {
		t.Fatalf("CommitGradebookCSVImport failed: %v", err)
	}
	if commitRes["appliedCount"].(int) != 1 || commitRes["skippedCount"].(int) != 1 {
		t.Fatalf("expected appliedCount=1 skippedCount=1, got %+v", commitRes)
	}

	// 7. Update weights with dropLowestRules and verify GetClassGradebook reflects it
	_, err = twSvc.UpdateClassGradebookWeights(ctx, teacher, classID, UpdateGradebookWeightsInput{
		Weights:               map[string]float64{"homework": 40, "quiz": 20, "midterm": 20, "final": 20, "participation": 0},
		MissingCategoryPolicy: "normalize",
		DropLowestRules:       map[string]int{"quiz": 1},
	})
	if err != nil {
		t.Fatalf("UpdateClassGradebookWeights failed: %v", err)
	}
	gb, err := asgSvc.GetClassGradebook(ctx, teacher, classID)
	if err != nil {
		t.Fatalf("GetClassGradebook failed: %v", err)
	}
	wc := gb["weightConfig"].(map[string]any)
	dlr := wc["dropLowestRules"].(map[string]int)
	if dlr["quiz"] != 1 {
		t.Fatalf("expected dropLowestRules[quiz]=1 in gradebook response, got %+v", dlr)
	}

	// 8. Verify audit logs recorded
	var auditCount int
	if err := pool.QueryRow(
		ctx,
		`SELECT COUNT(*) FROM security_audit_logs WHERE action IN ('gradebook.upsert_cell', 'gradebook.batch_grade_column', 'gradebook.csv_import')`,
	).Scan(&auditCount); err != nil || auditCount < 4 {
		t.Fatalf("expected >=4 gradebook audit logs, got %d (err=%v)", auditCount, err)
	}
}
