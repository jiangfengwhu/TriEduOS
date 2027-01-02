package service

import (
	"net/http"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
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
