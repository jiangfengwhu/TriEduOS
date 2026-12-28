package service

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// schoolScopedMemAuditStore implements repository.AuditStore with strict school isolation
// for unit-testing AuditService.Record, RecordTx, and ListAuditLogs across all 7 paths.
type schoolScopedMemAuditStore struct {
	records     []repository.SecurityAuditLog
	txCallCount int
	insertErr   error
}

func (s *schoolScopedMemAuditStore) Insert(_ context.Context, in repository.SecurityAuditLogInput) error {
	if s.insertErr != nil {
		return s.insertErr
	}
	s.records = append(s.records, repository.SecurityAuditLog{
		ID:             in.ID,
		SchoolID:       in.SchoolID,
		ActorID:        in.ActorID,
		ActorRole:      in.ActorRole,
		Action:         in.Action,
		ResourceType:   in.ResourceType,
		ResourceID:     in.ResourceID,
		BeforeSnapshot: in.BeforeSnapshot,
		AfterSnapshot:  in.AfterSnapshot,
		IPAddress:      in.IPAddress,
		UserAgent:      in.UserAgent,
		RequestID:      in.RequestID,
		CreatedAt:      in.CreatedAt.UTC().Format(time.RFC3339),
	})
	return nil
}

func (s *schoolScopedMemAuditStore) InsertTx(ctx context.Context, _ pgx.Tx, in repository.SecurityAuditLogInput) error {
	s.txCallCount++
	return s.Insert(ctx, in)
}

func (s *schoolScopedMemAuditStore) List(_ context.Context, filter repository.SecurityAuditLogFilter) ([]repository.SecurityAuditLog, int64, error) {
	matched := make([]repository.SecurityAuditLog, 0)
	for _, rec := range s.records {
		if filter.SchoolID != "" && rec.SchoolID != filter.SchoolID {
			continue
		}
		if filter.Action != "" && rec.Action != filter.Action {
			continue
		}
		if filter.ResourceType != "" && rec.ResourceType != filter.ResourceType {
			continue
		}
		if filter.ActorID != "" && rec.ActorID != filter.ActorID {
			continue
		}
		matched = append(matched, rec)
	}
	total := int64(len(matched))
	start := filter.Offset
	if start > len(matched) {
		return []repository.SecurityAuditLog{}, total, nil
	}
	end := start + filter.Limit
	if filter.Limit <= 0 || end > len(matched) {
		end = len(matched)
	}
	return matched[start:end], total, nil
}

type fakeAuditPaperScanStore struct {
	batch          repository.PaperScanBatchRecord
	pages          []repository.PaperScanPageRecord
	existingSubs   map[string]repository.PaperScanExistingSubmission
	useTxHook      bool
	txHookExecuted bool
	confirmCalls   int
}

func (f *fakeAuditPaperScanStore) CreatePaperScanBatchWithPages(_ context.Context, _ repository.PaperScanBatchRecord, _ []repository.PaperScanPageRecord) error {
	return nil
}

func (f *fakeAuditPaperScanStore) GetPaperScanBatch(_ context.Context, _ string) (*repository.PaperScanBatchRecord, error) {
	cp := f.batch
	return &cp, nil
}

func (f *fakeAuditPaperScanStore) ListPaperScanBatchesByAssignment(_ context.Context, _ string, _ int) ([]repository.PaperScanBatchRecord, error) {
	return []repository.PaperScanBatchRecord{f.batch}, nil
}

func (f *fakeAuditPaperScanStore) ListPaperScanPages(_ context.Context, _ string) ([]repository.PaperScanPageRecord, error) {
	return f.pages, nil
}

func (f *fakeAuditPaperScanStore) UpdatePaperScanPages(_ context.Context, _ string, _ []repository.PaperScanPageUpdate) error {
	return nil
}

func (f *fakeAuditPaperScanStore) ApplyPaperScanOCRPageUpdates(_ context.Context, _ string, _ []repository.PaperScanOCRPageUpdate) error {
	return nil
}

func (f *fakeAuditPaperScanStore) FinalizePaperScanBatchOCR(_ context.Context, _ string, _ []repository.PaperScanOCRPageUpdate, _, _ string) error {
	return nil
}

func (f *fakeAuditPaperScanStore) RecoverStaleProcessingBatches(_ context.Context, _ time.Time) (int64, error) {
	return 0, nil
}

func (f *fakeAuditPaperScanStore) ListExistingAssignmentSubmissions(_ context.Context, _ string) (map[string]repository.PaperScanExistingSubmission, error) {
	return f.existingSubs, nil
}

func (f *fakeAuditPaperScanStore) ConfirmPaperScanBatchSubmissions(
	ctx context.Context,
	batchID, assignmentID string,
	studentPages map[string][]repository.PaperScanPageRecord,
	actorID ...string,
) ([]repository.ArchivedPaperSubmission, error) {
	return f.ConfirmPaperScanBatchSubmissionsWithTxHook(ctx, batchID, assignmentID, studentPages, nil, actorID...)
}

func (f *fakeAuditPaperScanStore) ConfirmPaperScanBatchSubmissionsWithTxHook(
	ctx context.Context,
	_ string,
	_ string,
	studentPages map[string][]repository.PaperScanPageRecord,
	txHook func(ctx context.Context, tx pgx.Tx) error,
	_ ...string,
) ([]repository.ArchivedPaperSubmission, error) {
	f.confirmCalls++
	if txHook != nil {
		f.txHookExecuted = true
		if err := txHook(ctx, nil); err != nil {
			return nil, err
		}
	}
	f.batch.Status = "archived"
	out := make([]repository.ArchivedPaperSubmission, 0, len(studentPages))
	for sid, pgs := range studentPages {
		pageIDs := make([]string, 0, len(pgs))
		for _, p := range pgs {
			pageIDs = append(pageIDs, p.ID)
		}
		out = append(out, repository.ArchivedPaperSubmission{
			SubmissionID: "sub_" + sid,
			StudentID:    sid,
			PageIDs:      pageIDs,
		})
	}
	return out, nil
}

type fakeAuditPaperScanAssignmentReader struct {
	asg *repository.AssignmentRecord
}

func (f *fakeAuditPaperScanAssignmentReader) GetAssignmentByID(_ context.Context, _ string) (*repository.AssignmentRecord, error) {
	return f.asg, nil
}

type fakeAuditPaperScanClassReader struct {
	roster []repository.ClassStudentSummary
}

func (f *fakeAuditPaperScanClassReader) CanTeacherReadClass(_ context.Context, _ *auth.AuthUser, _ string, _ bool) (bool, error) {
	return true, nil
}

func (f *fakeAuditPaperScanClassReader) ListClassStudents(_ context.Context, _ string) ([]repository.ClassStudentSummary, error) {
	return f.roster, nil
}

type fakeAuditTextbookStore struct {
	ownerSchoolID *string
	createdBy     *string
	customSnap    map[string]any
	deletedCustom []string

	bindingSchoolID string
	bindingClassID  string
	bindingSnap     map[string]any
	deletedBindings []string
}

func (f *fakeAuditTextbookStore) GetTextbookOwnership(_ context.Context, _ string) (*string, *string, error) {
	return f.ownerSchoolID, f.createdBy, nil
}

func (f *fakeAuditTextbookStore) GetCustomTextbookAuditSnapshot(_ context.Context, _ string) (map[string]any, error) {
	return f.customSnap, nil
}

func (f *fakeAuditTextbookStore) DeleteCustomTextbook(_ context.Context, _, textbookID string) error {
	f.deletedCustom = append(f.deletedCustom, textbookID)
	return nil
}

func (f *fakeAuditTextbookStore) DeleteBinding(_ context.Context, _ string) (string, string, error) {
	return f.bindingSchoolID, f.bindingClassID, nil
}

func (f *fakeAuditTextbookStore) GetBindingAuditSnapshot(_ context.Context, _ string) (map[string]any, error) {
	return f.bindingSnap, nil
}

func (f *fakeAuditTextbookStore) ExecDeleteBinding(_ context.Context, bindingID string) error {
	f.deletedBindings = append(f.deletedBindings, bindingID)
	return nil
}

type fakeAuditTextbookClassAccess struct {
	owns bool
}

func (f *fakeAuditTextbookClassAccess) IsTeacherOfClass(_ context.Context, _ *auth.AuthUser, _ string) (bool, error) {
	return f.owns, nil
}

type fakeAuditClassCommentStore struct {
	comments    map[string]*repository.ClassCommentRecord
	canManage   bool
	softDeleted []string
}

func (f *fakeAuditClassCommentStore) GetCommentByID(_ context.Context, id string) (*repository.ClassCommentRecord, error) {
	rec, ok := f.comments[id]
	if !ok {
		return nil, apierror.NotFound("NOT_FOUND", "评论不存在")
	}
	cp := *rec
	return &cp, nil
}

func (f *fakeAuditClassCommentStore) UpdateCommentModeration(
	_ context.Context,
	id string,
	isPinned bool,
	isResolved bool,
	resolvedBy *string,
) (*repository.ClassCommentItem, error) {
	rec, ok := f.comments[id]
	if !ok {
		return nil, apierror.NotFound("NOT_FOUND", "评论不存在")
	}
	rec.IsPinned = isPinned
	rec.IsResolved = isResolved
	rec.ResolvedBy = resolvedBy
	return &repository.ClassCommentItem{
		ID:           rec.ID,
		SchoolID:     rec.SchoolID,
		ClassID:      rec.ClassID,
		TargetType:   rec.TargetType,
		TargetID:     rec.TargetID,
		Visibility:   rec.Visibility,
		AuthorUserID: rec.AuthorUserID,
		AuthorRole:   rec.AuthorRole,
		Body:         rec.Body,
		IsPinned:     rec.IsPinned,
		IsResolved:   rec.IsResolved,
		ResolvedBy:   rec.ResolvedBy,
	}, nil
}

func (f *fakeAuditClassCommentStore) SoftDeleteComment(_ context.Context, id, _ string) error {
	if _, ok := f.comments[id]; !ok {
		return apierror.NotFound("NOT_FOUND", "评论不存在")
	}
	f.softDeleted = append(f.softDeleted, id)
	return nil
}

func (f *fakeAuditClassCommentStore) CanTeacherReadClass(_ context.Context, _ *auth.AuthUser, _ string, _ bool) (bool, error) {
	return f.canManage, nil
}

func (f *fakeAuditClassCommentStore) GetAnnouncementCommentContext(_ context.Context, _ string) (*repository.AnnouncementCommentContext, error) {
	return nil, apierror.NotFound("NOT_FOUND", "not found")
}

func TestSecurityAudit_AllSevenPathsAndSchoolIsolation(t *testing.T) {
	auditStore := &schoolScopedMemAuditStore{}
	auditSvc := NewAuditService(auditStore)

	ctxA := WithAuditRequestMeta(context.Background(), AuditRequestMeta{
		IPAddress: "10.0.1.12",
		UserAgent: "TriEduOS-Test/1.0",
		RequestID: "req-school-a-001",
	})
	ctxB := WithAuditRequestMeta(context.Background(), AuditRequestMeta{
		IPAddress: "10.0.2.34",
		UserAgent: "TriEduOS-Test/1.0",
		RequestID: "req-school-b-001",
	})

	teacherA := &auth.AuthUser{ID: "usr_tea_a1", Role: "teacher", SchoolID: "sch_a"}
	adminA := &auth.AuthUser{ID: "usr_adm_a1", Role: "admin", SchoolID: "sch_a"}
	studentA := &auth.AuthUser{ID: "usr_stu_a1", Role: "student", SchoolID: "sch_a"}
	adminB := &auth.AuthUser{ID: "usr_adm_b1", Role: "admin", SchoolID: "sch_b"}
	teacherB := &auth.AuthUser{ID: "usr_tea_b1", Role: "teacher", SchoolID: "sch_b"}

	// 1 & 2. TimetableService: timetable.override.create & timetable.override.delete
	t.Run("TimetableService create and delete override audit", func(t *testing.T) {
		baseSlotID := "slot_a1"
		ttStore := &fakeTimetableOverrideStore{
			slots: map[string]*repository.TimetableSlot{
				baseSlotID: {
					ID:            baseSlotID,
					SchoolID:      "sch_a",
					ClassID:       "cls_a1",
					TeacherUserID: "usr_tea_orig",
					Subject:       "数学",
					StartTime:     "08:00",
					EndTime:       "08:45",
					PeriodLabel:   "第1节",
					Room:          "A-201",
				},
			},
			schoolUsers: map[string]string{
				"usr_tea_sub": "teacher",
				"usr_tea_a1":  "teacher",
			},
			userSchool: map[string]string{
				"usr_tea_sub": "sch_a",
				"usr_tea_a1":  "sch_a",
			},
		}
		ttSvc := &TimetableService{
			overrideRepo: ttStore,
			classAccess: &fakeTimetableClassAccess{
				classRoles: map[string]map[string]string{
					teacherA.ID: {"cls_a1": "homeroom"},
				},
			},
			notifyDispatcher: func(_ context.Context, _ *pgxpool.Pool, _ []repository.NotificationInput) error { return nil },
			asyncNotify:      false,
			now:              func() time.Time { return time.Date(2026, 4, 15, 8, 0, 0, 0, time.UTC) },
		}
		ttSvc.SetAuditService(auditSvc)

		created, err := ttSvc.CreateTimetableDateOverride(ctxA, teacherA, "cls_a1", CreateTimetableDateOverrideInput{
			BaseSlotID:    baseSlotID,
			OverrideDate:  "2026-04-16",
			OverrideType:  "substitute",
			TeacherUserID: "usr_tea_sub",
			Reason:        "原任课教师外出教研，安排代课",
			HandoverNote:  "请先讲评昨晚练习第3题",
		})
		if err != nil {
			t.Fatalf("CreateTimetableDateOverride failed: %v", err)
		}

		// Delete override (must snapshot before physical delete)
		if err := ttSvc.DeleteTimetableDateOverride(ctxA, teacherA, created.ID); err != nil {
			t.Fatalf("DeleteTimetableDateOverride failed: %v", err)
		}

		// Verify create log
		createLogs, _, _ := auditSvc.ListAuditLogs(ctxA, adminA, repository.SecurityAuditLogFilter{Action: "timetable.override.create"})
		if len(createLogs) != 1 {
			t.Fatalf("expected 1 timetable.override.create log, got %d", len(createLogs))
		}
		cLog := createLogs[0]
		if cLog.ResourceType != "timetable_date_override" || cLog.ResourceID != created.ID || cLog.ActorID != teacherA.ID || cLog.RequestID != "req-school-a-001" {
			t.Fatalf("unexpected create audit metadata: %+v", cLog)
		}
		if cLog.AfterSnapshot["classId"] != "cls_a1" || cLog.AfterSnapshot["teacherUserId"] != "usr_tea_sub" || cLog.AfterSnapshot["overrideType"] != "substitute" || cLog.AfterSnapshot["overrideDate"] != "2026-04-16" {
			t.Fatalf("incomplete create AfterSnapshot: %#v", cLog.AfterSnapshot)
		}
		if cLog.AfterSnapshot["baseSlotTeacherId"] != "usr_tea_orig" {
			t.Fatalf("expected baseSlotTeacherId=usr_tea_orig, got %#v", cLog.AfterSnapshot["baseSlotTeacherId"])
		}

		// Verify delete log
		deleteLogs, _, _ := auditSvc.ListAuditLogs(ctxA, adminA, repository.SecurityAuditLogFilter{Action: "timetable.override.delete"})
		if len(deleteLogs) != 1 {
			t.Fatalf("expected 1 timetable.override.delete log, got %d", len(deleteLogs))
		}
		dLog := deleteLogs[0]
		if dLog.BeforeSnapshot["overrideId"] != created.ID || dLog.BeforeSnapshot["teacherUserId"] != "usr_tea_sub" || dLog.BeforeSnapshot["overrideType"] != "substitute" {
			t.Fatalf("incomplete delete BeforeSnapshot: %#v", dLog.BeforeSnapshot)
		}
		if dLog.AfterSnapshot["deleted"] != true {
			t.Fatalf("expected AfterSnapshot.deleted=true, got %#v", dLog.AfterSnapshot)
		}
	})

	// 3. PaperScanService: paper_scan.batch.overwrite_confirm
	t.Run("PaperScanService overwrite confirm writes audit only on overwrite", func(t *testing.T) {
		stu1 := "stu_a1"
		stu2 := "stu_a2"
		score := 88.5
		submittedAt := "2026-04-14T10:00:00Z"

		makePaperScanSvc := func(existing map[string]repository.PaperScanExistingSubmission) (*PaperScanService, *fakeAuditPaperScanStore) {
			psStore := &fakeAuditPaperScanStore{
				batch: repository.PaperScanBatchRecord{
					ID:           "psb_a1",
					SchoolID:     "sch_a",
					ClassID:      "cls_a1",
					AssignmentID: "asg_a1",
					Status:       "ready",
				},
				pages: []repository.PaperScanPageRecord{
					{
						ID:               "psp_1",
						BatchID:          "psb_a1",
						FileKey:          "schools/sch_a/homework/usr_tea_a1/p1.jpg",
						MatchStatus:      "auto_matched",
						MatchedStudentID: &stu1,
						OCRRawText:       "敏感学生作答全文不应写入审计快照",
					},
					{
						ID:               "psp_2",
						BatchID:          "psb_a1",
						FileKey:          "schools/sch_a/homework/usr_tea_a1/p2.jpg",
						MatchStatus:      "auto_matched",
						MatchedStudentID: &stu2,
					},
				},
				existingSubs: existing,
			}
			svc := &PaperScanService{
				repo:      psStore,
				asgRepo:   &fakeAuditPaperScanAssignmentReader{asg: &repository.AssignmentRecord{ID: "asg_a1", ClassID: "cls_a1"}},
				classRepo: &fakeAuditPaperScanClassReader{roster: []repository.ClassStudentSummary{{StudentID: stu1, DisplayName: "林一鸣", StudentNo: "202601"}, {StudentID: stu2, DisplayName: "周雨晴", StudentNo: "202602"}}},
			}
			svc.SetAuditService(auditSvc)
			return svc, psStore
		}

		// 3a. No existing submissions -> no overwrite audit log written
		svcNoOverwrite, _ := makePaperScanSvc(nil)
		if _, err := svcNoOverwrite.ConfirmPaperScanBatch(ctxA, teacherA, "psb_a1"); err != nil {
			t.Fatalf("non-overwrite ConfirmPaperScanBatch failed: %v", err)
		}
		logsBefore, _, _ := auditSvc.ListAuditLogs(ctxA, adminA, repository.SecurityAuditLogFilter{Action: "paper_scan.batch.overwrite_confirm"})
		if len(logsBefore) != 0 {
			t.Fatalf("expected 0 overwrite audit logs when no existing submission is overwritten, got %d", len(logsBefore))
		}

		// 3b. With existing non-pending submission and ConfirmOverwrite=true -> writes audit via txHook
		svcOverwrite, psStore := makePaperScanSvc(map[string]repository.PaperScanExistingSubmission{
			stu1: {
				SubmissionID:     "sub_prev_1",
				StudentID:        stu1,
				Status:           "graded",
				SubmissionSource: "online",
				SubmittedAt:      &submittedAt,
				Score:            &score,
			},
		})
		if _, err := svcOverwrite.ConfirmPaperScanBatch(ctxA, teacherA, "psb_a1", ConfirmPaperScanBatchInput{
			ConfirmOverwrite: true,
		}); err != nil {
			t.Fatalf("overwrite ConfirmPaperScanBatch failed: %v", err)
		}
		if !psStore.txHookExecuted {
			t.Fatalf("expected ConfirmPaperScanBatchSubmissionsWithTxHook to be used for transactional audit")
		}
		logsAfter, _, _ := auditSvc.ListAuditLogs(ctxA, adminA, repository.SecurityAuditLogFilter{Action: "paper_scan.batch.overwrite_confirm"})
		if len(logsAfter) != 1 {
			t.Fatalf("expected 1 paper_scan.batch.overwrite_confirm log, got %d", len(logsAfter))
		}
		ovLog := logsAfter[0]
		if ovLog.ResourceType != "paper_scan_batch" || ovLog.ResourceID != "psb_a1" {
			t.Fatalf("unexpected paper scan audit target: %+v", ovLog)
		}
		if ovLog.AfterSnapshot["assignmentId"] != "asg_a1" || ovLog.AfterSnapshot["confirmOverwrite"] != true || ovLog.AfterSnapshot["overwrittenCount"] != 1 {
			t.Fatalf("incomplete paper scan AfterSnapshot: %#v", ovLog.AfterSnapshot)
		}
		studentsSnap, ok := ovLog.BeforeSnapshot["overwrittenStudents"].([]map[string]any)
		if !ok || len(studentsSnap) != 1 || studentsSnap[0]["studentId"] != stu1 || studentsSnap[0]["previousSubmissionId"] != "sub_prev_1" {
			t.Fatalf("unexpected overwrittenStudents snapshot: %#v", ovLog.BeforeSnapshot["overwrittenStudents"])
		}
	})

	// 4 & 5. TextbookService: textbook.custom.delete & textbook.binding.delete
	t.Run("TextbookService delete custom textbook and delete binding audit", func(t *testing.T) {
		schoolA := "sch_a"
		creator := teacherA.ID
		tbStore := &fakeAuditTextbookStore{
			ownerSchoolID: &schoolA,
			createdBy:     &creator,
			customSnap: map[string]any{
				"textbookId":      "tb_custom_a1",
				"schoolId":        "sch_a",
				"titleZh":         "八年级校本数学拓展",
				"subjectCode":     "math",
				"stage":           "middle",
				"gradeLevel":      8,
				"editionName":     "校本版",
				"createdByUserId": creator,
				"secretToken":     "must-be-sanitized",
			},
			bindingSchoolID: "sch_a",
			bindingClassID:  "cls_a1",
			bindingSnap: map[string]any{
				"bindingId":       "ctb_a1",
				"schoolId":        "sch_a",
				"classId":         "cls_a1",
				"className":       "八年级1班",
				"subjectCode":     "math",
				"textbookId":      "tb_custom_a1",
				"textbookTitleZh": "八年级校本数学拓展",
			},
		}
		tbSvc := &TextbookService{
			bindingDeleteStore: tbStore,
			customDeleteStore:  tbStore,
			classAccess:        &fakeAuditTextbookClassAccess{owns: true},
		}
		tbSvc.SetAuditService(auditSvc)

		if err := tbSvc.DeleteCustomTextbook(ctxA, teacherA, "tb_custom_a1"); err != nil {
			t.Fatalf("DeleteCustomTextbook failed: %v", err)
		}
		if err := tbSvc.DeleteBinding(ctxA, teacherA, "ctb_a1"); err != nil {
			t.Fatalf("DeleteBinding failed: %v", err)
		}

		customLogs, _, _ := auditSvc.ListAuditLogs(ctxA, adminA, repository.SecurityAuditLogFilter{Action: "textbook.custom.delete"})
		if len(customLogs) != 1 {
			t.Fatalf("expected 1 textbook.custom.delete log, got %d", len(customLogs))
		}
		if customLogs[0].BeforeSnapshot["titleZh"] != "八年级校本数学拓展" || customLogs[0].AfterSnapshot["deleted"] != true {
			t.Fatalf("unexpected custom textbook delete snapshots: before=%#v after=%#v", customLogs[0].BeforeSnapshot, customLogs[0].AfterSnapshot)
		}
		if _, leaked := customLogs[0].BeforeSnapshot["secretToken"]; leaked {
			t.Fatalf("expected sensitive key secretToken to be stripped by SanitizeAuditSnapshot")
		}

		bindingLogs, _, _ := auditSvc.ListAuditLogs(ctxA, adminA, repository.SecurityAuditLogFilter{Action: "textbook.binding.delete"})
		if len(bindingLogs) != 1 {
			t.Fatalf("expected 1 textbook.binding.delete log, got %d", len(bindingLogs))
		}
		if bindingLogs[0].BeforeSnapshot["textbookTitleZh"] != "八年级校本数学拓展" || bindingLogs[0].BeforeSnapshot["className"] != "八年级1班" || bindingLogs[0].AfterSnapshot["deleted"] != true {
			t.Fatalf("unexpected binding delete snapshots: before=%#v after=%#v", bindingLogs[0].BeforeSnapshot, bindingLogs[0].AfterSnapshot)
		}
	})

	// 6 & 7. ClassCommentService: class_comment.moderate & class_comment.delete (self_retract vs moderator_delete)
	t.Run("ClassCommentService moderate and delete distinguish self vs moderator and truncate body", func(t *testing.T) {
		clsA1 := "cls_a1"
		longBody := strings.Repeat("这是一条很长的班级答疑评论内容用于验证截断摘要保护隐私", 10)
		cmStore := &fakeAuditClassCommentStore{
			canManage: true,
			comments: map[string]*repository.ClassCommentRecord{
				"cmt_a1": {
					ID:           "cmt_a1",
					SchoolID:     "sch_a",
					ClassID:      &clsA1,
					TargetType:   repository.CommentTargetAssignment,
					TargetID:     "asg_a1",
					Visibility:   repository.CommentVisibilityPublic,
					AuthorUserID: studentA.ID,
					AuthorRole:   "student",
					Body:         longBody,
				},
				"cmt_a2": {
					ID:           "cmt_a2",
					SchoolID:     "sch_a",
					ClassID:      &clsA1,
					TargetType:   repository.CommentTargetClassQA,
					TargetID:     "cls_a1",
					Visibility:   repository.CommentVisibilityPublic,
					AuthorUserID: studentA.ID,
					AuthorRole:   "student",
					Body:         "同学自己发错消息准备撤回",
				},
			},
		}
		cmSvc := &ClassCommentService{auditStore: cmStore}
		cmSvc.SetAuditService(auditSvc)

		pinned := true
		resolved := true
		if _, err := cmSvc.UpdateCommentModeration(ctxA, teacherA, "cmt_a1", UpdateClassCommentInput{
			IsPinned:   &pinned,
			IsResolved: &resolved,
		}); err != nil {
			t.Fatalf("UpdateCommentModeration failed: %v", err)
		}

		// Moderator deletes student's comment
		if err := cmSvc.DeleteComment(ctxA, teacherA, "cmt_a1"); err != nil {
			t.Fatalf("DeleteComment (moderator) failed: %v", err)
		}
		// Student self-retracts own comment
		if err := cmSvc.DeleteComment(ctxA, studentA, "cmt_a2"); err != nil {
			t.Fatalf("DeleteComment (self) failed: %v", err)
		}

		modLogs, _, _ := auditSvc.ListAuditLogs(ctxA, adminA, repository.SecurityAuditLogFilter{Action: "class_comment.moderate"})
		if len(modLogs) != 1 {
			t.Fatalf("expected 1 class_comment.moderate log, got %d", len(modLogs))
		}
		preview, _ := modLogs[0].BeforeSnapshot["bodyPreview"].(string)
		if utf8.RuneCountInString(preview) > 61 || !strings.HasSuffix(preview, "…") {
			t.Fatalf("expected truncated bodyPreview (<=61 runes with ellipsis), got len=%d %q", utf8.RuneCountInString(preview), preview)
		}
		if modLogs[0].AfterSnapshot["isPinned"] != true || modLogs[0].AfterSnapshot["isResolved"] != true || modLogs[0].AfterSnapshot["pinnedChanged"] != true {
			t.Fatalf("unexpected moderate AfterSnapshot: %#v", modLogs[0].AfterSnapshot)
		}

		delLogs, _, _ := auditSvc.ListAuditLogs(ctxA, adminA, repository.SecurityAuditLogFilter{Action: "class_comment.delete"})
		if len(delLogs) != 2 {
			t.Fatalf("expected 2 class_comment.delete logs, got %d", len(delLogs))
		}
		if delLogs[0].AfterSnapshot["isSelfDelete"] != false || delLogs[0].AfterSnapshot["deleteMode"] != "moderator_delete" {
			t.Fatalf("expected moderator_delete for teacher deleting student comment, got %#v", delLogs[0].AfterSnapshot)
		}
		if delLogs[1].AfterSnapshot["isSelfDelete"] != true || delLogs[1].AfterSnapshot["deleteMode"] != "self_retract" {
			t.Fatalf("expected self_retract for student deleting own comment, got %#v", delLogs[1].AfterSnapshot)
		}
	})

	// 8. School B writes a record, verify strict cross-school isolation via AuditService.ListAuditLogs
	t.Run("School isolation in AuditService.ListAuditLogs", func(t *testing.T) {
		schoolB := "sch_b"
		creatorB := teacherB.ID
		tbSvcB := &TextbookService{
			customDeleteStore: &fakeAuditTextbookStore{
				ownerSchoolID: &schoolB,
				createdBy:     &creatorB,
				customSnap:    map[string]any{"textbookId": "tb_custom_b1", "titleZh": "B校自编讲义"},
			},
		}
		tbSvcB.SetAuditService(auditSvc)
		if err := tbSvcB.DeleteCustomTextbook(ctxB, teacherB, "tb_custom_b1"); err != nil {
			t.Fatalf("School B DeleteCustomTextbook failed: %v", err)
		}

		// School A admin sees all 8 records from School A (7 actions, with 2 comment deletes) and 0 from School B
		logsA, totalA, err := auditSvc.ListAuditLogs(ctxA, adminA, repository.SecurityAuditLogFilter{
			SchoolID: "sch_b", // Attempted cross-tenant filter override must be ignored
			Limit:    50,
		})
		if err != nil {
			t.Fatalf("ListAuditLogs(adminA) failed: %v", err)
		}
		if totalA != 8 || len(logsA) != 8 {
			t.Fatalf("expected 8 School A audit logs, got total=%d len=%d", totalA, len(logsA))
		}
		for _, rec := range logsA {
			if rec.SchoolID != "sch_a" {
				t.Fatalf("cross-school leak into School A query: %+v", rec)
			}
		}

		// School B admin sees only School B's 1 record
		logsB, totalB, err := auditSvc.ListAuditLogs(ctxB, adminB, repository.SecurityAuditLogFilter{Limit: 50})
		if err != nil {
			t.Fatalf("ListAuditLogs(adminB) failed: %v", err)
		}
		if totalB != 1 || len(logsB) != 1 || logsB[0].ResourceID != "tb_custom_b1" {
			t.Fatalf("expected only School B record, got total=%d logs=%+v", totalB, logsB)
		}

		// Non-admin teacher is rejected with 403
		if _, _, err := auditSvc.ListAuditLogs(ctxA, teacherA, repository.SecurityAuditLogFilter{}); err == nil {
			t.Fatalf("expected 403 error for non-admin calling ListAuditLogs")
		}
	})

	// 9. Audit store failure surfaces explicit error (never silently swallowed)
	t.Run("Audit store failure returns error explicitly", func(t *testing.T) {
		failingStore := &schoolScopedMemAuditStore{insertErr: errors.New("db unavailable")}
		failingAudit := NewAuditService(failingStore)

		schoolA := "sch_a"
		creator := teacherA.ID
		tbSvc := &TextbookService{
			customDeleteStore: &fakeAuditTextbookStore{
				ownerSchoolID: &schoolA,
				createdBy:     &creator,
			},
		}
		tbSvc.SetAuditService(failingAudit)

		if err := tbSvc.DeleteCustomTextbook(ctxA, teacherA, "tb_fail_1"); err == nil {
			t.Fatalf("expected error when audit store insert fails")
		}
	})
}
