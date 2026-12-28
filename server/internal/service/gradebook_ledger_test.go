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
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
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

func TestCollectSortedGradebookKeys(t *testing.T) {
	updates := []CSVParsedCellUpdate{
		{AssignmentID: "asg_b", StudentID: "stu_2"},
		{AssignmentID: "asg_a", StudentID: "stu_2"},
		{AssignmentID: "asg_b", StudentID: "stu_1"},
		{AssignmentID: "asg_a", StudentID: "stu_1"},
		{AssignmentID: "asg_a", StudentID: "stu_2"}, // duplicate
	}
	keys := collectSortedGradebookKeys(updates)
	want := []gradebookSubmissionKey{
		{AssignmentID: "asg_a", StudentID: "stu_1"},
		{AssignmentID: "asg_a", StudentID: "stu_2"},
		{AssignmentID: "asg_b", StudentID: "stu_1"},
		{AssignmentID: "asg_b", StudentID: "stu_2"},
	}
	if len(keys) != len(want) {
		t.Fatalf("expected %d unique keys, got %d: %+v", len(want), len(keys), keys)
	}
	for i := range want {
		if keys[i] != want[i] {
			t.Fatalf("key[%d]: want %+v, got %+v", i, want[i], keys[i])
		}
	}
}

func TestPlanCSVGradebookWrites_RulesAndDuplicates(t *testing.T) {
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	submittedAt := now.Add(-2 * time.Hour)
	s70, s80, s90, s95 := 70.0, 80.0, 90.0, 95.0

	policyByAsg := map[string]string{
		"asg_imm":    GradeReleasePolicyImmediate,
		"asg_manual": GradeReleasePolicyManual,
	}

	existing := map[gradebookSubmissionKey]gradebookExistingSubmission{
		{AssignmentID: "asg_imm", StudentID: "stu_online"}: {
			ID: "sub_online", AssignmentID: "asg_imm", StudentID: "stu_online",
			Status: "submitted", Score: nil, SubmittedAt: &submittedAt,
		},
		{AssignmentID: "asg_imm", StudentID: "stu_graded"}: {
			ID: "sub_graded", AssignmentID: "asg_imm", StudentID: "stu_graded",
			Status: "graded", Score: &s70, SubmittedAt: nil,
		},
		{AssignmentID: "asg_imm", StudentID: "stu_excused"}: {
			ID: "sub_excused", AssignmentID: "asg_imm", StudentID: "stu_excused",
			Status: "excused", Score: nil, SubmittedAt: nil,
		},
	}

	// Case 1: overwriteGraded=false, overwriteExcused=false, duplicate new cells + excused + mixed release policies
	updates := []CSVParsedCellUpdate{
		{AssignmentID: "asg_imm", StudentID: "stu_online", Status: "graded", Score: &s90},
		{AssignmentID: "asg_imm", StudentID: "stu_graded", Status: "graded", Score: &s95},     // skipped (overwriteGraded=false)
		{AssignmentID: "asg_imm", StudentID: "stu_excused", Status: "graded", Score: &s80},    // skipped (overwriteExcused=false)
		{AssignmentID: "asg_manual", StudentID: "stu_new_dup", Status: "graded", Score: &s80}, // applied (draft)
		{AssignmentID: "asg_manual", StudentID: "stu_new_dup", Status: "graded", Score: &s95}, // skipped (duplicate + overwriteGraded=false)
		{AssignmentID: "asg_manual", StudentID: "stu_new_ex", Status: "excused", Score: nil},  // applied (excused)
		{AssignmentID: "asg_manual", StudentID: "stu_new_ex", Status: "graded", Score: &s90},  // skipped (duplicate excused + overwriteExcused=false)
	}
	sortedKeys := collectSortedGradebookKeys(updates)
	toUpdate, toInsert, stats := planCSVGradebookWrites(updates, sortedKeys, existing, policyByAsg, "tch_1", now, false, false)

	if stats.AppliedCount != 3 || stats.SkippedCount != 4 || stats.GradedCount != 2 || stats.ExcusedCount != 1 || stats.ReleasedGradedCount != 1 || stats.DraftGradedCount != 1 {
		t.Fatalf("unexpected stats for case 1: %+v", stats)
	}
	if len(toUpdate) != 1 {
		t.Fatalf("expected 1 update row (stu_online), got %+v", toUpdate)
	}
	if toUpdate[0].ID != "sub_online" || toUpdate[0].IsOfflineEntry != false || toUpdate[0].GradeReleaseStatus != GradeReleaseStatusReleased || toUpdate[0].GradeReleasedAt == nil || toUpdate[0].GradeReleasedBy == nil {
		t.Fatalf("unexpected online update row: %+v", toUpdate[0])
	}
	if len(toInsert) != 2 {
		t.Fatalf("expected 2 deduplicated insert rows, got %+v", toInsert)
	}
	for _, ins := range toInsert {
		switch ins.StudentID {
		case "stu_new_dup":
			if ins.Status != "graded" || ins.Score == nil || *ins.Score != 80.0 || ins.GradeReleaseStatus != GradeReleaseStatusDraft || ins.GradeReleasedAt != nil || ins.GradeReleasedBy != nil {
				t.Fatalf("unexpected draft duplicate insert row: %+v", ins)
			}
		case "stu_new_ex":
			if ins.Status != "excused" || ins.Score != nil {
				t.Fatalf("unexpected excused insert row: %+v", ins)
			}
		default:
			t.Fatalf("unexpected insert student: %+v", ins)
		}
	}

	// Case 2: overwriteGraded=true, overwriteExcused=true -> later duplicate wins, still deduplicated to 1 write row
	toUpdate2, toInsert2, stats2 := planCSVGradebookWrites(updates, sortedKeys, existing, policyByAsg, "tch_1", now, true, true)
	if stats2.AppliedCount != 7 || stats2.SkippedCount != 0 || stats2.GradedCount != 6 || stats2.ExcusedCount != 1 {
		t.Fatalf("unexpected stats for case 2: %+v", stats2)
	}
	if len(toUpdate2) != 3 || len(toInsert2) != 2 {
		t.Fatalf("expected 3 updates and 2 deduplicated inserts, got updates=%d inserts=%d", len(toUpdate2), len(toInsert2))
	}
	for _, ins := range toInsert2 {
		if ins.StudentID == "stu_new_dup" && (ins.Score == nil || *ins.Score != 95.0) {
			t.Fatalf("expected later duplicate score 95.0 to win, got %+v", ins)
		}
		if ins.StudentID == "stu_new_ex" && (ins.Status != "graded" || ins.Score == nil || *ins.Score != 90.0) {
			t.Fatalf("expected excused overwritten by 90.0 when overwriteExcused=true, got %+v", ins)
		}
	}
}

type gradebookTxQueryTracer struct {
	mu          sync.Mutex
	inTx        bool
	txCoreSQLs  []string
	totalTxCore atomic.Int64
}

func (tr *gradebookTxQueryTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	q := strings.TrimSpace(data.SQL)
	upper := strings.ToUpper(q)
	tr.mu.Lock()
	defer tr.mu.Unlock()
	if strings.HasPrefix(upper, "BEGIN") {
		tr.inTx = true
		return ctx
	}
	if strings.HasPrefix(upper, "COMMIT") || strings.HasPrefix(upper, "ROLLBACK") {
		tr.inTx = false
		return ctx
	}
	if tr.inTx {
		tr.txCoreSQLs = append(tr.txCoreSQLs, q)
		tr.totalTxCore.Add(1)
	}
	return ctx
}

func (tr *gradebookTxQueryTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {
}

func (tr *gradebookTxQueryTracer) Reset() {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	tr.inTx = false
	tr.txCoreSQLs = nil
	tr.totalTxCore.Store(0)
}

func (tr *gradebookTxQueryTracer) TxCoreCount() int {
	return int(tr.totalTxCore.Load())
}

func (tr *gradebookTxQueryTracer) TxCoreSQLs() []string {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	out := make([]string, len(tr.txCoreSQLs))
	copy(out, tr.txCoreSQLs)
	return out
}

func setupTracedGradebookTestPool(t *testing.T) (*pgxpool.Pool, *gradebookTxQueryTracer, context.Context) {
	t.Helper()
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 gradebook batch integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	t.Cleanup(cancel)

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	t.Cleanup(func() { adminPool.Close() })

	schemaName := fmt.Sprintf("test_gb_batch_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	tracer := &gradebookTxQueryTracer{}
	poolCfg, err := pgxpool.ParseConfig(testDSN)
	if err != nil {
		t.Fatalf("ParseConfig failed: %v", err)
	}
	poolCfg.MaxConns = 12
	poolCfg.MinConns = 2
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
	return pool, tracer, ctx
}

type seededGradebookClass struct {
	schoolID   string
	teacher    *auth.AuthUser
	classID    string
	courseID   string
	studentIDs []string
	studentNos []string
}

func seedIsolatedGradebookClass(t *testing.T, ctx context.Context, pool *pgxpool.Pool, studentCount int) seededGradebookClass {
	t.Helper()
	var schoolID, teacherID string
	if err := pool.QueryRow(ctx, `SELECT school_id, homeroom_teacher_id FROM grades_classes WHERE id = 'cls_mid_8a' LIMIT 1`).Scan(&schoolID, &teacherID); err != nil {
		t.Fatalf("load seeded school/teacher: %v", err)
	}

	classID := auth.NewID("cls", 10)
	courseID := auth.NewID("crs", 10)
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '批量压测班', 'Batch Perf Class', '2026-2027', $3)`,
		classID, schoolID, teacherID,
	); err != nil {
		t.Fatalf("insert test class: %v", err)
	}
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
		 VALUES ($1, $2, $3, $4, 'MATH-GB', '数学', 'Math', 'middle')`,
		courseID, schoolID, classID, teacherID,
	); err != nil {
		t.Fatalf("insert test course: %v", err)
	}

	stuIDs := make([]string, studentCount)
	emails := make([]string, studentCount)
	namesZh := make([]string, studentCount)
	namesEn := make([]string, studentCount)
	rpIDs := make([]string, studentCount)
	stuNos := make([]string, studentCount)
	enrollIDs := make([]string, studentCount)
	for i := range studentCount {
		stuID := fmt.Sprintf("usr_gb_%s_%03d", classID, i)
		stuNo := fmt.Sprintf("GB2026%03d", i+1)
		stuIDs[i] = stuID
		emails[i] = fmt.Sprintf("%s@test.edu", stuID)
		namesZh[i] = fmt.Sprintf("压测学生%03d", i+1)
		namesEn[i] = fmt.Sprintf("Perf Student %03d", i+1)
		rpIDs[i] = fmt.Sprintf("rp_%s", stuID)
		stuNos[i] = stuNo
		enrollIDs[i] = fmt.Sprintf("ce_%s", stuID)
	}

	if _, err := pool.Exec(
		ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		 SELECT id, $1::text, email, name_zh, name_en, 'student', 'active'
		 FROM UNNEST($2::text[], $3::text[], $4::text[], $5::text[]) AS t(id, email, name_zh, name_en)`,
		schoolID, stuIDs, emails, namesZh, namesEn,
	); err != nil {
		t.Fatalf("seed students: %v", err)
	}
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO role_profiles (id, user_id, role, class_id, student_no)
		 SELECT rp_id, uid, 'student', $1::text, sno
		 FROM UNNEST($2::text[], $3::text[], $4::text[]) AS t(rp_id, uid, sno)`,
		classID, rpIDs, stuIDs, stuNos,
	); err != nil {
		t.Fatalf("seed role_profiles: %v", err)
	}
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO class_enrollments (id, class_id, student_user_id)
		 SELECT ce_id, $1::text, uid
		 FROM UNNEST($2::text[], $3::text[]) AS t(ce_id, uid)`,
		classID, enrollIDs, stuIDs,
	); err != nil {
		t.Fatalf("seed class_enrollments: %v", err)
	}

	return seededGradebookClass{
		schoolID:   schoolID,
		teacher:    &auth.AuthUser{ID: teacherID, SchoolID: schoolID, Role: "teacher"},
		classID:    classID,
		courseID:   courseID,
		studentIDs: stuIDs,
		studentNos: stuNos,
	}
}

func seedGradebookAssignments(
	t *testing.T,
	ctx context.Context,
	pool *pgxpool.Pool,
	cls seededGradebookClass,
	count int,
	startOffset int,
	policyFn func(i int) string,
) ([]string, []string) {
	t.Helper()
	asgIDs := make([]string, count)
	titles := make([]string, count)
	dueBase := time.Now().UTC().Add(-24 * time.Hour)
	for i := range count {
		num := startOffset + i + 1
		asgID := fmt.Sprintf("asg_gb_%s_%02d", cls.classID, num)
		title := fmt.Sprintf("批次作业%02d", num)
		policy := GradeReleasePolicyImmediate
		if policyFn != nil {
			policy = policyFn(i)
		}
		if _, err := pool.Exec(
			ctx,
			`INSERT INTO assignments (
			     id, class_id, course_id, teacher_user_id, title_zh, title_en,
			     assignment_type, max_score, due_at, status,
			     questions_json, knowledge_points_json, target_student_ids_json, grade_release_policy
			 )
			 VALUES ($1, $2, $3, $4, $5, $6, 'homework', 100, $7, 'published', '[]', '[]', '[]', $8)`,
			asgID, cls.classID, cls.courseID, cls.teacher.ID, title, fmt.Sprintf("Batch HW %02d", num),
			dueBase.Add(time.Duration(num)*time.Minute), policy,
		); err != nil {
			t.Fatalf("insert assignment %d: %v", num, err)
		}
		asgIDs[i] = asgID
		titles[i] = title
	}
	return asgIDs, titles
}

func TestGradebookCSVImport_BatchUNNEST_PGIntegration(t *testing.T) {
	pool, tracer, ctx := setupTracedGradebookTestPool(t)
	cls := seedIsolatedGradebookClass(t, ctx, pool, 50)
	asgIDs, titles := seedGradebookAssignments(t, ctx, pool, cls, 20, 0, func(i int) string {
		if i%2 == 0 {
			return GradeReleasePolicyImmediate
		}
		return GradeReleasePolicyManual
	})

	classRepo := repository.NewClassRepository(pool)
	asgRepo := repository.NewAssignmentRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	auditSvc := NewAuditService(repository.NewAuditRepository(pool))
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)
	asgSvc.SetAuditService(auditSvc)

	// Pre-seed 3 special existing submissions on asg 0:
	// - stu 0: online submitted (submitted_at != NULL, is_offline_entry = FALSE) -> must preserve is_offline_entry = FALSE
	// - stu 1: already graded offline (score = 72) -> skipped when overwriteGraded = false
	// - stu 2: already excused -> skipped when overwriteExcused = false
	subTime := time.Now().UTC().Add(-3 * time.Hour)
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, submitted_at, is_offline_entry)
		 VALUES
		   ($1, $2, $3, 'online answer', 'submitted', NULL, $4, FALSE),
		   ($5, $2, $6, '', 'graded', 72, NULL, TRUE),
		   ($7, $2, $8, '', 'excused', NULL, NULL, TRUE)`,
		auth.NewID("sub", 10), asgIDs[0], cls.studentIDs[0], subTime,
		auth.NewID("sub", 10), cls.studentIDs[1],
		auth.NewID("sub", 10), cls.studentIDs[2],
	); err != nil {
		t.Fatalf("seed existing submissions: %v", err)
	}

	// Build 50x20 = 1,000-cell CSV + 1 duplicate row for stu 0 (1,001 cells total, 1,000 unique keys)
	var sb strings.Builder
	sb.WriteString("学号")
	for _, title := range titles {
		sb.WriteString(",")
		sb.WriteString(title)
		sb.WriteString(" (/100)")
	}
	sb.WriteString("\n")
	for sIdx, sno := range cls.studentNos {
		sb.WriteString(sno)
		for aIdx := range titles {
			sb.WriteString(",")
			if sIdx == 49 && aIdx == 19 {
				sb.WriteString("EX") // null-score excused cell
			} else {
				sb.WriteString(fmt.Sprintf("%d", 60+((sIdx+aIdx)%41)))
			}
		}
		sb.WriteString("\n")
	}
	// Duplicate row for stu 0 on asg 0 (should be skipped when overwriteGraded=false)
	sb.WriteString(cls.studentNos[0])
	sb.WriteString(",99")
	for i := 1; i < len(titles); i++ {
		sb.WriteString(",")
	}
	sb.WriteString("\n")

	overwriteFalse := false
	tracer.Reset()
	res, err := asgSvc.CommitGradebookCSVImport(ctx, cls.teacher, cls.classID, GradebookCSVImportInput{
		CSVContent:       sb.String(),
		OverwriteGraded:  &overwriteFalse,
		OverwriteExcused: false,
	})
	if err != nil {
		t.Fatalf("CommitGradebookCSVImport (50x20) failed: %v", err)
	}

	// 1. Verify O(1) SQL statement count inside the transaction (<= 4 core statements)
	txCoreCount := tracer.TxCoreCount()
	if txCoreCount > 4 {
		t.Fatalf("expected <= 4 core SQL statements inside transaction for 50x20 CSV import, got %d:\n%s", txCoreCount, strings.Join(tracer.TxCoreSQLs(), "\n---\n"))
	}

	// 2. Verify statistics:
	// Total parsed cells = 1001; skipped = 3 (stu1 graded + stu2 excused + duplicate stu0 row); applied = 998 (997 graded + 1 excused)
	if res["appliedCount"].(int) != 998 || res["skippedCount"].(int) != 3 || res["excusedCount"].(int) != 1 || res["gradedCount"].(int) != 997 {
		t.Fatalf("unexpected 50x20 commit stats: %+v", res)
	}
	if res["gradeReleaseStatus"] != "mixed" {
		t.Fatalf("expected mixed gradeReleaseStatus, got %+v", res)
	}
	if res["draftGradedCount"].(int) == 0 || res["releasedGradedCount"].(int) == 0 {
		t.Fatalf("expected both draft and released graded counts > 0, got %+v", res)
	}

	// 3. Verify DB row semantics:
	// - stu 0 on asg 0: score=60 (first row won over duplicate 99 because overwriteGraded=false), is_offline_entry=FALSE, released
	var st0Status, st0Rel string
	var st0Score *float64
	var st0Offline bool
	var st0RelAt *time.Time
	var st0RelBy *string
	if err := pool.QueryRow(
		ctx,
		`SELECT status, score, is_offline_entry, grade_release_status, grade_released_at, grade_released_by
		 FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`,
		asgIDs[0], cls.studentIDs[0],
	).Scan(&st0Status, &st0Score, &st0Offline, &st0Rel, &st0RelAt, &st0RelBy); err != nil {
		t.Fatalf("query stu0 asg0: %v", err)
	}
	if st0Status != "graded" || st0Score == nil || *st0Score != 60 || st0Offline != false || st0Rel != GradeReleaseStatusReleased || st0RelAt == nil || st0RelBy == nil {
		t.Fatalf("unexpected stu0 asg0 state: status=%s score=%v offline=%v rel=%s relAt=%v relBy=%v", st0Status, st0Score, st0Offline, st0Rel, st0RelAt, st0RelBy)
	}

	// - stu 0 on asg 1 (manual release policy): draft, grade_released_at IS NULL, grade_released_by IS NULL
	var st0a1Rel string
	var st0a1RelAt *time.Time
	var st0a1RelBy *string
	if err := pool.QueryRow(
		ctx,
		`SELECT grade_release_status, grade_released_at, grade_released_by
		 FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`,
		asgIDs[1], cls.studentIDs[0],
	).Scan(&st0a1Rel, &st0a1RelAt, &st0a1RelBy); err != nil {
		t.Fatalf("query stu0 asg1: %v", err)
	}
	if st0a1Rel != GradeReleaseStatusDraft || st0a1RelAt != nil || st0a1RelBy != nil {
		t.Fatalf("expected manual assignment to be draft with NULL release metadata, got rel=%s at=%v by=%v", st0a1Rel, st0a1RelAt, st0a1RelBy)
	}

	// - stu 1 on asg 0: remained 72
	var st1Score *float64
	if err := pool.QueryRow(ctx, `SELECT score FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`, asgIDs[0], cls.studentIDs[1]).Scan(&st1Score); err != nil || st1Score == nil || *st1Score != 72 {
		t.Fatalf("expected stu1 asg0 to remain 72, got %v (err=%v)", st1Score, err)
	}

	// - stu 2 on asg 0: remained excused
	var st2Status string
	if err := pool.QueryRow(ctx, `SELECT status FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`, asgIDs[0], cls.studentIDs[2]).Scan(&st2Status); err != nil || st2Status != "excused" {
		t.Fatalf("expected stu2 asg0 to remain excused, got %q (err=%v)", st2Status, err)
	}

	// - stu 49 on asg 19: excused with NULL score
	var st49Status string
	var st49Score *float64
	if err := pool.QueryRow(ctx, `SELECT status, score FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`, asgIDs[19], cls.studentIDs[49]).Scan(&st49Status, &st49Score); err != nil || st49Status != "excused" || st49Score != nil {
		t.Fatalf("expected stu49 asg19 excused with NULL score, got status=%q score=%v err=%v", st49Status, st49Score, err)
	}

	// 4. Test chunking above 1,000 rows: add 2 more assignments -> 50x22 = 1,100 unique cells
	extraAsgIDs, extraTitles := seedGradebookAssignments(t, ctx, pool, cls, 2, 20, nil)
	allTitles := append(append([]string{}, titles...), extraTitles...)
	_ = extraAsgIDs
	var sbLarge strings.Builder
	sbLarge.WriteString("学号")
	for _, title := range allTitles {
		sbLarge.WriteString(",")
		sbLarge.WriteString(title)
	}
	sbLarge.WriteString("\n")
	for _, sno := range cls.studentNos {
		sbLarge.WriteString(sno)
		for range allTitles {
			sbLarge.WriteString(",88")
		}
		sbLarge.WriteString("\n")
	}

	overwriteTrue := true
	tracer.Reset()
	resLarge, err := asgSvc.CommitGradebookCSVImport(ctx, cls.teacher, cls.classID, GradebookCSVImportInput{
		CSVContent:       sbLarge.String(),
		OverwriteGraded:  &overwriteTrue,
		OverwriteExcused: true,
	})
	if err != nil {
		t.Fatalf("CommitGradebookCSVImport (1100 cells chunked) failed: %v", err)
	}
	if resLarge["appliedCount"].(int) != 1100 || resLarge["skippedCount"].(int) != 0 {
		t.Fatalf("unexpected chunked commit stats: %+v", resLarge)
	}
	// 2 preload chunks + 1 update chunk (1000 rows) + 1 insert chunk (100 rows) + 1 audit = 5 core statements
	if got := tracer.TxCoreCount(); got > 6 {
		t.Fatalf("expected chunked 1100-cell import to execute <= 6 core SQL statements, got %d", got)
	}
}

func TestBatchGradeAssignmentColumn_BatchUNNEST_PGIntegration(t *testing.T) {
	pool, tracer, ctx := setupTracedGradebookTestPool(t)
	cls := seedIsolatedGradebookClass(t, ctx, pool, 50)
	asgIDs, _ := seedGradebookAssignments(t, ctx, pool, cls, 3, 0, nil)

	classRepo := repository.NewClassRepository(pool)
	asgRepo := repository.NewAssignmentRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	auditSvc := NewAuditService(repository.NewAuditRepository(pool))
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)
	asgSvc.SetAuditService(auditSvc)

	subTime := time.Now().UTC().Add(-2 * time.Hour)

	// Mode 1: zero_missing_overdue on asg 0
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, grade_note, submitted_at, is_offline_entry)
		 VALUES
		   ($1, $2, $3, 'online work', 'submitted', NULL, NULL, $4, FALSE),
		   ($5, $2, $6, 'late work', 'late', NULL, NULL, $4, FALSE),
		   ($7, $2, $8, '', 'graded', 85, 'existing note', NULL, TRUE),
		   ($9, $2, $10, '', 'excused', NULL, 'medical', NULL, TRUE)`,
		auth.NewID("sub", 10), asgIDs[0], cls.studentIDs[0], subTime,
		auth.NewID("sub", 10), cls.studentIDs[1],
		auth.NewID("sub", 10), cls.studentIDs[2],
		auth.NewID("sub", 10), cls.studentIDs[3],
	); err != nil {
		t.Fatalf("seed asg0 submissions: %v", err)
	}

	noteZero := "逾期缺交置零"
	tracer.Reset()
	resZero, err := asgSvc.BatchGradeAssignmentColumn(ctx, cls.teacher, cls.classID, asgIDs[0], BatchGradeAssignmentInput{
		Mode:      BatchGradeModeZeroMissingOverdue,
		GradeNote: &noteZero,
	})
	if err != nil {
		t.Fatalf("BatchGradeAssignmentColumn(zero_missing_overdue) failed: %v", err)
	}
	if got := tracer.TxCoreCount(); got > 4 {
		t.Fatalf("expected <= 4 core SQL statements for 50-student batch column grade, got %d", got)
	}
	if resZero["updatedCount"].(int) != 46 || resZero["skippedSubmittedCount"].(int) != 2 || resZero["skippedGradedCount"].(int) != 1 || resZero["skippedExcusedCount"].(int) != 1 {
		t.Fatalf("unexpected zero_missing_overdue stats: %+v", resZero)
	}

	// Mode 2: fill_default with overwriteGraded=true on asg 0 (updates online submitted + graded + previously zeroed, skips excused)
	score80 := 80.0
	tracer.Reset()
	resFill, err := asgSvc.BatchGradeAssignmentColumn(ctx, cls.teacher, cls.classID, asgIDs[0], BatchGradeAssignmentInput{
		Mode:            BatchGradeModeFillDefault,
		Score:           &score80,
		OverwriteGraded: true,
	})
	if err != nil {
		t.Fatalf("BatchGradeAssignmentColumn(fill_default) failed: %v", err)
	}
	if got := tracer.TxCoreCount(); got > 4 {
		t.Fatalf("expected <= 4 core SQL statements for fill_default, got %d", got)
	}
	if resFill["updatedCount"].(int) != 49 || resFill["skippedExcusedCount"].(int) != 1 {
		t.Fatalf("unexpected fill_default stats: %+v", resFill)
	}
	// Verify online student (stu 0) kept is_offline_entry = FALSE, and graded student (stu 2) preserved existing grade_note
	var stu0Offline bool
	var stu0Score *float64
	if err := pool.QueryRow(ctx, `SELECT is_offline_entry, score FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`, asgIDs[0], cls.studentIDs[0]).Scan(&stu0Offline, &stu0Score); err != nil {
		t.Fatalf("query stu0: %v", err)
	}
	if stu0Offline != false || stu0Score == nil || *stu0Score != 80 {
		t.Fatalf("expected stu0 offline=false score=80, got offline=%v score=%v", stu0Offline, stu0Score)
	}
	var stu2Note *string
	if err := pool.QueryRow(ctx, `SELECT grade_note FROM submissions WHERE assignment_id = $1 AND student_user_id = $2`, asgIDs[0], cls.studentIDs[2]).Scan(&stu2Note); err != nil || stu2Note == nil || *stu2Note != "existing note" {
		t.Fatalf("expected stu2 to preserve existing grade_note when input GradeNote is nil, got %v (err=%v)", stu2Note, err)
	}

	// Mode 3: excuse_missing on asg 1
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, submitted_at, is_offline_entry)
		 VALUES ($1, $2, $3, 'online', 'submitted', $4, FALSE)`,
		auth.NewID("sub", 10), asgIDs[1], cls.studentIDs[0], subTime,
	); err != nil {
		t.Fatalf("seed asg1 submission: %v", err)
	}
	tracer.Reset()
	resEx, err := asgSvc.BatchGradeAssignmentColumn(ctx, cls.teacher, cls.classID, asgIDs[1], BatchGradeAssignmentInput{
		Mode: BatchGradeModeExcuseMissing,
	})
	if err != nil {
		t.Fatalf("BatchGradeAssignmentColumn(excuse_missing) failed: %v", err)
	}
	if got := tracer.TxCoreCount(); got > 4 {
		t.Fatalf("expected <= 4 core SQL statements for excuse_missing, got %d", got)
	}
	if resEx["updatedCount"].(int) != 49 || resEx["skippedSubmittedCount"].(int) != 1 {
		t.Fatalf("unexpected excuse_missing stats: %+v", resEx)
	}
}

func TestGradebookBatchConcurrency_NoDeadlock_PGIntegration(t *testing.T) {
	pool, _, ctx := setupTracedGradebookTestPool(t)
	cls := seedIsolatedGradebookClass(t, ctx, pool, 30)
	asgIDs, titles := seedGradebookAssignments(t, ctx, pool, cls, 4, 0, nil)

	classRepo := repository.NewClassRepository(pool)
	asgRepo := repository.NewAssignmentRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	auditSvc := NewAuditService(repository.NewAuditRepository(pool))
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)
	asgSvc.SetAuditService(auditSvc)

	// Build two CSV payloads with opposite student & column orders to stress lock ordering
	buildCSV := func(reverseStudents, reverseCols bool, baseScore int) string {
		var sb strings.Builder
		sb.WriteString("学号")
		colIdx := make([]int, len(titles))
		for i := range titles {
			if reverseCols {
				colIdx[i] = len(titles) - 1 - i
			} else {
				colIdx[i] = i
			}
			sb.WriteString(",")
			sb.WriteString(titles[colIdx[i]])
		}
		sb.WriteString("\n")
		for i := range cls.studentNos {
			sIdx := i
			if reverseStudents {
				sIdx = len(cls.studentNos) - 1 - i
			}
			sb.WriteString(cls.studentNos[sIdx])
			for _, c := range colIdx {
				sb.WriteString(fmt.Sprintf(",%d", baseScore+((sIdx+c)%10)))
			}
			sb.WriteString("\n")
		}
		return sb.String()
	}

	csvFwd := buildCSV(false, false, 80)
	csvRev := buildCSV(true, true, 85)
	overwriteTrue := true
	score75 := 75.0

	var wg sync.WaitGroup
	errCh := make(chan error, 16)

	for i := range 4 {
		wg.Add(1)
		go func(iter int) {
			defer wg.Done()
			payload := csvFwd
			if iter%2 == 1 {
				payload = csvRev
			}
			if _, err := asgSvc.CommitGradebookCSVImport(ctx, cls.teacher, cls.classID, GradebookCSVImportInput{
				CSVContent:       payload,
				OverwriteGraded:  &overwriteTrue,
				OverwriteExcused: true,
			}); err != nil {
				errCh <- fmt.Errorf("csv worker %d: %w", iter, err)
			}
		}(i)
	}

	for i := range len(asgIDs) {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			if _, err := asgSvc.BatchGradeAssignmentColumn(ctx, cls.teacher, cls.classID, asgIDs[idx], BatchGradeAssignmentInput{
				Mode:             BatchGradeModeFillDefault,
				Score:            &score75,
				OverwriteGraded:  true,
				OverwriteExcused: true,
			}); err != nil {
				errCh <- fmt.Errorf("column worker %d: %w", idx, err)
			}
		}(i)
	}

	wg.Wait()
	close(errCh)

	for err := range errCh {
		if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && (pgErr.Code == "40P01" || pgErr.Code == "23505") {
			t.Fatalf("unexpected PostgreSQL deadlock/unique conflict (%s): %v", pgErr.Code, err)
		}
		t.Fatalf("concurrent batch gradebook operation failed: %v", err)
	}
}
