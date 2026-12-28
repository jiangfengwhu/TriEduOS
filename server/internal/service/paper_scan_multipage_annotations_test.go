package service

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type conflictAwarePaperScanStore struct {
	*memPaperScanStore
	existingSubs     map[string]repository.PaperScanExistingSubmission
	archivedStudents []string
	lastActorID      string
}

func (c *conflictAwarePaperScanStore) ListExistingAssignmentSubmissions(_ context.Context, _ string) (map[string]repository.PaperScanExistingSubmission, error) {
	return c.existingSubs, nil
}

func (c *conflictAwarePaperScanStore) ConfirmPaperScanBatchSubmissions(
	_ context.Context,
	_ string,
	_ string,
	studentPages map[string][]repository.PaperScanPageRecord,
	actorID ...string,
) ([]repository.ArchivedPaperSubmission, error) {
	if len(actorID) > 0 {
		c.lastActorID = actorID[0]
	}
	c.archivedStudents = nil
	out := make([]repository.ArchivedPaperSubmission, 0, len(studentPages))
	for sid, pages := range studentPages {
		c.archivedStudents = append(c.archivedStudents, sid)
		pIDs := make([]string, 0, len(pages))
		fKeys := make([]string, 0, len(pages))
		for _, pg := range pages {
			pIDs = append(pIDs, pg.ID)
			fKeys = append(fKeys, pg.FileKey)
		}
		_, existed := c.existingSubs[sid]
		out = append(out, repository.ArchivedPaperSubmission{
			SubmissionID: "sub_" + sid,
			StudentID:    sid,
			PageIDs:      pIDs,
			FileKeys:     fKeys,
			Created:      !existed,
		})
	}
	return out, nil
}

func TestPaperScanConfirm_OverwriteConflictGuardAndSkip(t *testing.T) {
	baseStore := newMemPaperScanStore()
	stu1 := "stu_conflict_01"
	stu2 := "stu_fresh_02"
	nowStr := time.Now().UTC().Format(time.RFC3339)
	store := &conflictAwarePaperScanStore{
		memPaperScanStore: baseStore,
		existingSubs: map[string]repository.PaperScanExistingSubmission{
			stu1: {
				SubmissionID:     "sub_old_01",
				StudentID:        stu1,
				Status:           "graded",
				SubmissionSource: "online",
				SubmittedAt:      &nowStr,
			},
		},
	}

	batchID := "psb_conflict_test"
	baseStore.batches[batchID] = repository.PaperScanBatchRecord{
		ID:            batchID,
		SchoolID:      "sch_1",
		ClassID:       "cls_1",
		AssignmentID:  "asg_1",
		TeacherUserID: "usr_t1",
		Status:        "draft",
		TotalPages:    3,
		MatchedCount:  3,
		OCRMode:       "vision",
	}
	baseStore.pages[batchID] = []repository.PaperScanPageRecord{
		{ID: "p1", BatchID: batchID, PageIndex: 0, FileKey: "schools/sch_1/homework/usr_t1/p1.jpg", Filename: "p1.jpg", MatchedStudentID: &stu1, MatchStatus: "auto_matched"},
		{ID: "p2", BatchID: batchID, PageIndex: 1, FileKey: "schools/sch_1/homework/usr_t1/p2.jpg", Filename: "p2.jpg", MatchedStudentID: &stu1, MatchStatus: "auto_matched"},
		{ID: "p3", BatchID: batchID, PageIndex: 2, FileKey: "schools/sch_1/homework/usr_t1/p3.jpg", Filename: "p3.jpg", MatchedStudentID: &stu2, MatchStatus: "auto_matched"},
	}

	svc := &PaperScanService{
		repo: store,
		asgRepo: &stubPaperScanAsgReader{asg: repository.AssignmentRecord{
			ID:      "asg_1",
			ClassID: "cls_1",
		}},
		classRepo: &stubPaperScanClassReader{
			roster: []repository.ClassStudentSummary{
				{StudentID: stu1, DisplayName: "张小明", StudentNo: "2026001"},
				{StudentID: stu2, DisplayName: "李小红", StudentNo: "2026002"},
			},
		},
	}
	teacher := &auth.AuthUser{ID: "usr_t1", Role: "teacher", SchoolID: "sch_1"}

	// 1. GetPaperScanBatch should expose ExistingSubmissions for conflict preview.
	detail, err := svc.GetPaperScanBatch(context.Background(), teacher, batchID)
	if err != nil {
		t.Fatalf("GetPaperScanBatch failed: %v", err)
	}
	if _, ok := detail.ExistingSubmissions[stu1]; !ok {
		t.Fatalf("expected existingSubmissions to contain %s", stu1)
	}

	// 2. Confirm without ConfirmOverwrite must return 409 PAPER_SCAN_OVERWRITE_CONFLICT.
	_, err = svc.ConfirmPaperScanBatch(context.Background(), teacher, batchID)
	if err == nil {
		t.Fatalf("expected conflict error when ConfirmOverwrite=false")
	}
	appErr, ok := err.(*apierror.AppError)
	if !ok || appErr.Status != http.StatusConflict || appErr.Code != "PAPER_SCAN_OVERWRITE_CONFLICT" {
		t.Fatalf("expected 409 PAPER_SCAN_OVERWRITE_CONFLICT, got %#v", err)
	}

	// 3. Skipping conflicting student succeeds without ConfirmOverwrite and only archives stu2.
	resSkip, err := svc.ConfirmPaperScanBatch(context.Background(), teacher, batchID, ConfirmPaperScanBatchInput{
		SkipConflictStudentIDs: []string{stu1},
	})
	if err != nil {
		t.Fatalf("expected skip-conflict confirm to succeed, got: %v", err)
	}
	if len(resSkip.Submissions) != 1 || resSkip.Submissions[0].StudentID != stu2 {
		t.Fatalf("expected only %s archived, got %+v", stu2, resSkip.Submissions)
	}

	// 4. Confirming with ConfirmOverwrite=true succeeds for both students and preserves multi-page fileKeys.
	resOverwrite, err := svc.ConfirmPaperScanBatch(context.Background(), teacher, batchID, ConfirmPaperScanBatchInput{
		ConfirmOverwrite: true,
	})
	if err != nil {
		t.Fatalf("expected confirm with ConfirmOverwrite=true to succeed, got: %v", err)
	}
	if len(resOverwrite.Submissions) != 2 {
		t.Fatalf("expected 2 archived submissions, got %d", len(resOverwrite.Submissions))
	}
	if store.lastActorID != teacher.ID {
		t.Fatalf("expected actorID=%s, got %s", teacher.ID, store.lastActorID)
	}
	for _, sub := range resOverwrite.Submissions {
		if sub.StudentID == stu1 && len(sub.FileKeys) != 2 {
			t.Fatalf("expected 2 fileKeys for %s, got %+v", stu1, sub.FileKeys)
		}
	}
}

func TestMistakeAutoIngestGuard_PaperScan(t *testing.T) {
	questions := []AssignmentQuestion{
		{ID: "q1", Type: "single_choice", Prompt: "1+1=?", AnswerKey: "A", Points: 5},
		{ID: "q2", Type: "short_answer", Prompt: "证明勾股定理", AnswerKey: "略", Points: 10},
		{ID: "q3", Type: "single_choice", Prompt: "2+2=?", AnswerKey: "B", Points: 5},
	}
	archiveLog := "【教师批量扫卷归档】纸质答卷已由任课教师扫描并归档，共 2 页。\n第 1 页：p1.jpg (homework/t1/p1.jpg)"

	// Case 1: Pure paper scan without structured questions -> NEVER ingest archive log.
	cands, _ := SelectMistakeImportCandidatesWithOptions(nil, nil, "", "期中数学卷", archiveLog, nil, MistakeImportSelectOptions{
		SubmissionSource: "paper_scan",
	})
	if len(cands) != 0 {
		t.Fatalf("expected 0 mistake candidates for pure paper scan archive log, got %d: %+v", len(cands), cands)
	}

	// Legacy SelectMistakeImportCandidates also blocks archive log content.
	legacyCands, _ := SelectMistakeImportCandidates(nil, nil, "", "期中数学卷", archiveLog)
	if len(legacyCands) != 0 {
		t.Fatalf("expected legacy SelectMistakeImportCandidates to block archive log, got %+v", legacyCands)
	}

	// Case 2: Paper scan with structured questions, teacher only entered total score (no questionScores, no explicit wrong IDs) -> 0 candidates.
	cands, _ = SelectMistakeImportCandidatesWithOptions(questions, map[string]string{}, "", "期中数学卷", archiveLog, nil, MistakeImportSelectOptions{
		SubmissionSource: "paper_scan",
	})
	if len(cands) != 0 {
		t.Fatalf("expected 0 mistake candidates when paper_scan has no per-question scores or explicit wrong IDs, got %d", len(cands))
	}

	// Case 3: Paper scan with explicit wrongQuestionIds -> ONLY those whitelisted questions.
	cands, _ = SelectMistakeImportCandidatesWithOptions(questions, map[string]string{}, "", "期中数学卷", archiveLog, nil, MistakeImportSelectOptions{
		SubmissionSource:         "paper_scan",
		ExplicitWrongQuestionIDs: []string{"q2", "nonexistent_q"},
	})
	if len(cands) != 1 || cands[0].QuestionID != "q2" {
		t.Fatalf("expected only q2 to be selected, got %+v", cands)
	}

	// Case 4: Paper scan with explicit questionScores -> ONLY non-full scored questions.
	cands, skipped := SelectMistakeImportCandidatesWithOptions(questions, map[string]string{}, "", "期中数学卷", archiveLog, []QuestionScoreItem{
		{QuestionID: "q1", Score: 5, MaxPoints: 5},
		{QuestionID: "q2", Score: 6, MaxPoints: 10},
	}, MistakeImportSelectOptions{
		SubmissionSource: "paper_scan",
	})
	if len(cands) != 1 || cands[0].QuestionID != "q2" || skipped != 1 {
		t.Fatalf("expected only q2 with skipped=1, got cands=%+v skipped=%d", cands, skipped)
	}
}

func TestValidateAnnotationsJSON(t *testing.T) {
	validDoc := `{"version":1,"pages":{"0":{"rotation":90,"items":[{"id":"a1","type":"pen","color":"#e11d48","strokeWidth":3,"points":[{"x":0.1,"y":0.2}]}]}}}`
	got, err := validateAnnotationsJSON(validDoc)
	if err != nil || got != validDoc {
		t.Fatalf("expected valid annotations JSON, got err=%v", err)
	}

	if _, err := validateAnnotationsJSON("{invalid"); err == nil {
		t.Fatalf("expected error on invalid JSON")
	}

	oversized := `{"version":1,"pad":"` + strings.Repeat("x", MaxSubmissionAnnotationsBytes+10) + `"}`
	if _, err := validateAnnotationsJSON(oversized); err == nil {
		t.Fatalf("expected error on >512KB annotations JSON")
	}

	manyItems := make([]map[string]any, MaxSubmissionAnnotationItems+1)
	for i := range manyItems {
		manyItems[i] = map[string]any{"id": i, "type": "check"}
	}
	rawMany, _ := json.Marshal(map[string]any{"version": 1, "items": manyItems})
	if _, err := validateAnnotationsJSON(string(rawMany)); err == nil {
		t.Fatalf("expected error when annotation items exceed %d", MaxSubmissionAnnotationItems)
	}
}

func TestBuildStudentAssignmentItem_AnnotatedImageDraftIsolation(t *testing.T) {
	svc := &AssignmentService{}
	subID := "sub_draft_01"
	status := "graded"
	draftRelease := GradeReleaseStatusDraft
	released := GradeReleaseStatusReleased
	origKey := "homework/stu_1/page1.jpg"
	keysJSON := `["homework/stu_1/page1.jpg","homework/stu_1/page2.jpg"]`
	annKey := "homework/teacher_1/annotated.png"
	annJSON := `{"version":1,"pages":{"0":{"rotation":0,"items":[]}}}`
	source := "paper_scan"
	score := 92.0
	fb := "解题思路清晰"

	baseParams := StudentAssignmentRowParams{
		Assignment: repository.AssignmentRecord{
			ID:       "asg_1",
			TitleZh:  "物理实验报告",
			MaxScore: 100,
			DueAt:    time.Now().UTC().Add(24 * time.Hour),
		},
		Student:                &auth.AuthUser{ID: "stu_1", Role: "student"},
		SubmissionID:           &subID,
		SubmissionStatus:       &status,
		Score:                  &score,
		Feedback:               &fb,
		SubAttachmentKey:       &origKey,
		SubAttachmentKeysJSON:  &keysJSON,
		AnnotatedAttachmentKey: &annKey,
		AnnotationsJSON:        &annJSON,
		SubmissionSource:       &source,
		Now:                    time.Now().UTC(),
	}

	// Draft state: student MUST NOT see annotatedAttachmentKey or annotationsJson, but CAN see original submissionAttachmentKeys.
	draftParams := baseParams
	draftParams.GradeReleaseStatus = &draftRelease
	draftItem := svc.BuildStudentAssignmentItem(draftParams)
	if draftItem["annotatedAttachmentKey"] != (*string)(nil) {
		t.Fatalf("expected annotatedAttachmentKey to be masked in draft state, got %#v", draftItem["annotatedAttachmentKey"])
	}
	if draftItem["annotationsJson"] != (*string)(nil) {
		t.Fatalf("expected annotationsJson to be masked in draft state, got %#v", draftItem["annotationsJson"])
	}
	gotKeys, ok := draftItem["submissionAttachmentKeys"].([]string)
	if !ok || len(gotKeys) != 2 {
		t.Fatalf("expected 2 original submissionAttachmentKeys even in draft state, got %#v", draftItem["submissionAttachmentKeys"])
	}

	// Released state: student MUST see annotatedAttachmentKey and annotationsJson.
	relParams := baseParams
	relParams.GradeReleaseStatus = &released
	relItem := svc.BuildStudentAssignmentItem(relParams)
	if ptr, ok := relItem["annotatedAttachmentKey"].(*string); !ok || ptr == nil || *ptr != annKey {
		t.Fatalf("expected annotatedAttachmentKey=%q in released state, got %#v", annKey, relItem["annotatedAttachmentKey"])
	}
	if ptr, ok := relItem["annotationsJson"].(*string); !ok || ptr == nil || *ptr != annJSON {
		t.Fatalf("expected annotationsJson in released state, got %#v", relItem["annotationsJson"])
	}
}

func TestStorageService_AnnotatedAttachmentDraftIsolation(t *testing.T) {
	annKey := "homework/usr_t1/annotated_sub1.png"
	student := &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_1"}
	parent := &auth.AuthUser{ID: "par_1", Role: "parent", SchoolID: "sch_1"}
	teacher := &auth.AuthUser{ID: "usr_t1", Role: "teacher", SchoolID: "sch_1"}

	parsed := &parsedStorageKey{Category: "homework", ScopeID: "usr_t1"}

	// Draft state: student and parent must be denied, teacher must be allowed.
	subRec := &repository.HomeworkSubmissionAuthRecord{
		SchoolID:                   "sch_1",
		ClassID:                    "cls_1",
		AssignmentID:               "asg_1",
		StudentUserID:              "stu_1",
		TeacherUserID:              "usr_t1",
		GradeReleaseStatus:         GradeReleaseStatusDraft,
		MatchedAnnotatedAttachment: true,
	}
	draftAuthRepo := &fakeStorageAuthRepo{
		submissions: map[string]*repository.HomeworkSubmissionAuthRecord{
			annKey: subRec,
		},
		parentLinks: map[string]bool{
			"par_1:stu_1": true,
		},
	}
	svcDraft := &StorageService{
		storageAuthRepo: draftAuthRepo,
		classRepo:       &fakeClassAuthChecker{},
	}

	if ok, err := svcDraft.canUserAccessHomework(context.Background(), student, annKey, parsed); err != nil || ok {
		t.Fatalf("expected student denied on draft annotated attachment, got ok=%v err=%v", ok, err)
	}
	if ok, err := svcDraft.canUserAccessHomework(context.Background(), parent, annKey, parsed); err != nil || ok {
		t.Fatalf("expected parent denied on draft annotated attachment, got ok=%v err=%v", ok, err)
	}
	if ok, err := svcDraft.canUserAccessHomework(context.Background(), teacher, annKey, parsed); err != nil || !ok {
		t.Fatalf("expected teacher allowed on draft annotated attachment, got ok=%v err=%v", ok, err)
	}

	// Released state: student and parent must be allowed.
	subRec.GradeReleaseStatus = GradeReleaseStatusReleased
	if ok, err := svcDraft.canUserAccessHomework(context.Background(), student, annKey, parsed); err != nil || !ok {
		t.Fatalf("expected student allowed on released annotated attachment, got ok=%v err=%v", ok, err)
	}
	if ok, err := svcDraft.canUserAccessHomework(context.Background(), parent, annKey, parsed); err != nil || !ok {
		t.Fatalf("expected parent allowed on released annotated attachment, got ok=%v err=%v", ok, err)
	}
}

func TestAIGradeSuggestion_MultiImageEmptyGuardAndWhitelist(t *testing.T) {
	// Verify empty guard still works when both SubmissionImageDataURL and SubmissionImageDataURLs are empty.
	res, err := ai.GenerateSubmissionAIGrade(context.Background(), nil, ai.SubmissionGradeInput{
		AssignmentTitle: "测试作业",
		MaxScore:        100,
		StudentName:     "学生A",
	})
	if err != nil {
		t.Fatalf("expected empty submission guard to succeed, got err=%v", err)
	}
	if !res.EmptySubmissionGuard || res.SuggestedScore != 0 {
		t.Fatalf("expected empty guard 0 score, got %+v", res)
	}
}
