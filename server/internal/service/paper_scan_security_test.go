package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type stubPaperScanBindingFinder struct {
	bindingsByKey map[string][]repository.AttachmentBinding
	classesInSch  map[string]string
}

func (f *stubPaperScanBindingFinder) FindAttachmentBindingsByKey(_ context.Context, key string) ([]repository.AttachmentBinding, error) {
	if f == nil {
		return nil, nil
	}
	return f.bindingsByKey[key], nil
}

func (f *stubPaperScanBindingFinder) IsClassInSchool(_ context.Context, classID, schoolID string) (bool, error) {
	if f == nil {
		return false, nil
	}
	return f.classesInSch[classID] == schoolID, nil
}

type recordingPaperScanConfirmStore struct {
	*memPaperScanStore
	confirmCalls int
}

func (s *recordingPaperScanConfirmStore) ConfirmPaperScanBatchSubmissions(
	ctx context.Context,
	batchID string,
	assignmentID string,
	studentPages map[string][]repository.PaperScanPageRecord,
	actorID ...string,
) ([]repository.ArchivedPaperSubmission, error) {
	s.confirmCalls++
	out := make([]repository.ArchivedPaperSubmission, 0, len(studentPages))
	for sid := range studentPages {
		out = append(out, repository.ArchivedPaperSubmission{
			StudentID: sid,
		})
	}
	return out, nil
}

func TestPaperScanService_SecurityAttachmentOwnershipAndOccupancy(t *testing.T) {
	roster := []repository.ClassStudentSummary{
		{StudentID: "stu_1", DisplayName: "林一鸣", StudentNo: "20260801"},
	}
	teacherA := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}
	teacherB := &auth.AuthUser{ID: "usr_t2", SchoolID: "sch_01", Role: "teacher"}
	adminA := &auth.AuthUser{ID: "usr_admin", SchoolID: "sch_01", Role: "admin"}

	t.Run("rejects same-school non-homework sensitive categories without OCR or DB write", func(t *testing.T) {
		sensitiveKeys := []string{
			"schools/sch_01/leave-attachments/usr_t1/leave_note.jpg",
			"schools/sch_01/messages/usr_t1/private_msg.png",
			"schools/sch_01/mistake-photos/usr_t1/mistake.jpg",
			"schools/sch_01/lesson-materials/usr_t1/slides.png",
		}

		for _, key := range sensitiveKeys {
			memStore := newMemPaperScanStore()
			svc := newTestPaperScanService(memStore, roster)
			defer func() { _ = svc.Shutdown(context.Background()) }()

			var ocrCalled atomic.Int64
			svc.canRunVisionFn = func(context.Context) bool { return true }
			svc.extractOCRFn = func(_ context.Context, _, _ string) (string, string, string, bool) {
				ocrCalled.Add(1)
				return "leaked", "", "", true
			}

			_, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacherA, "asg_01", CreatePaperScanBatchInput{
				Files: []PaperScanFileInput{{FileKey: key, Filename: "x.jpg", ContentType: "image/jpeg"}},
			}, nil)
			if err == nil {
				t.Fatalf("expected error for sensitive category key %q", key)
			}
			appErr, ok := err.(*apierror.AppError)
			if !ok || (appErr.Status != http.StatusBadRequest && appErr.Status != http.StatusForbidden) {
				t.Fatalf("expected 400/403 for %q, got %#v", key, err)
			}
			if ocrCalled.Load() != 0 {
				t.Fatalf("expected 0 OCR calls for rejected key %q, got %d", key, ocrCalled.Load())
			}
			if len(memStore.batches) != 0 {
				t.Fatalf("expected 0 batches persisted for rejected key %q", key)
			}
		}
	})

	t.Run("rejects same-school other teacher homework key with 403", func(t *testing.T) {
		memStore := newMemPaperScanStore()
		svc := newTestPaperScanService(memStore, roster)
		defer func() { _ = svc.Shutdown(context.Background()) }()

		var ocrCalled atomic.Int64
		svc.canRunVisionFn = func(context.Context) bool { return true }
		svc.extractOCRFn = func(_ context.Context, _, _ string) (string, string, string, bool) {
			ocrCalled.Add(1)
			return "leaked", "", "", true
		}

		_, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacherB, "asg_01", CreatePaperScanBatchInput{
			Files: []PaperScanFileInput{{
				FileKey:     "schools/sch_01/homework/usr_t1/scan_01.jpg",
				Filename:    "scan_01.jpg",
				ContentType: "image/jpeg",
			}},
		}, nil)
		appErr, ok := err.(*apierror.AppError)
		if !ok || appErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden for other teacher's key, got %#v", err)
		}
		if ocrCalled.Load() != 0 || len(memStore.batches) != 0 {
			t.Fatalf("expected 0 OCR calls and 0 persisted batches")
		}
	})

	t.Run("rejects duplicate fileKey within same batch", func(t *testing.T) {
		memStore := newMemPaperScanStore()
		svc := newTestPaperScanService(memStore, roster)
		defer func() { _ = svc.Shutdown(context.Background()) }()

		dupKey := "schools/sch_01/homework/usr_t1/dup.jpg"
		_, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacherA, "asg_01", CreatePaperScanBatchInput{
			Files: []PaperScanFileInput{
				{FileKey: dupKey, Filename: "dup1.jpg", ContentType: "image/jpeg"},
				{FileKey: dupKey, Filename: "dup2.jpg", ContentType: "image/jpeg"},
			},
		}, nil)
		appErr, ok := err.(*apierror.AppError)
		if !ok || appErr.Status != http.StatusBadRequest {
			t.Fatalf("expected 400 BadRequest for duplicate fileKey, got %#v", err)
		}
	})

	t.Run("blocks hijacking unarchived paper_scan_page occupied by another teacher", func(t *testing.T) {
		occupiedKey := "schools/sch_01/homework/usr_t1/unarchived.jpg"
		finder := &stubPaperScanBindingFinder{
			bindingsByKey: map[string][]repository.AttachmentBinding{
				occupiedKey: {{
					EntityType:  repository.AttachmentEntityPaperScanPage,
					EntityID:    "psp_existing_1",
					OwnerUserID: "usr_t1",
					SchoolID:    "sch_01",
				}},
			},
		}

		// Even if admin or another module tries to bind an already-occupied paper_scan_page into a new batch, it is blocked.
		memStore := newMemPaperScanStore()
		svc := newTestPaperScanService(memStore, roster)
		svc.attachmentFinder = finder
		defer func() { _ = svc.Shutdown(context.Background()) }()

		if _, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacherB, "asg_01", CreatePaperScanBatchInput{
			Files: []PaperScanFileInput{{FileKey: occupiedKey, Filename: "u.jpg", ContentType: "image/jpeg"}},
		}, nil); err == nil {
			t.Fatalf("expected teacherB to be blocked from binding teacherA's unarchived paper_scan_page")
		}

		if _, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), adminA, "asg_01", CreatePaperScanBatchInput{
			Files: []PaperScanFileInput{{FileKey: occupiedKey, Filename: "u.jpg", ContentType: "image/jpeg"}},
		}, nil); err == nil {
			t.Fatalf("expected admin to be blocked from re-binding already occupied paper_scan_page into another batch")
		}

		// Another teacher also cannot bind it directly into a homework submission via validateAttachmentKeyForWrite.
		if _, err := validateAttachmentKeyForWrite(context.Background(), occupiedKey, attachmentWritePolicy{
			User:              teacherB,
			AllowedCategories: []storage.Category{storage.CategoryHomework},
			EntityType:        repository.AttachmentEntitySubmission,
			Finder:            finder,
		}); err == nil {
			t.Fatalf("expected validateAttachmentKeyForWrite to block teacherB from binding occupied paper_scan_page")
		}
	})

	t.Run("ConfirmPaperScanBatch blocks dirty historical pages and allows legitimate same-owner or admin archival", func(t *testing.T) {
		stu1 := "stu_1"
		ownKey := "schools/sch_01/homework/usr_t1/valid_page.jpg"
		dirtyLeaveKey := "schools/sch_01/leave-attachments/usr_t1/dirty_leave.jpg"
		otherTeacherKey := "schools/sch_01/homework/usr_t2/stolen.jpg"

		finder := &stubPaperScanBindingFinder{
			bindingsByKey: map[string][]repository.AttachmentBinding{
				ownKey: {{
					EntityType:  repository.AttachmentEntityPaperScanPage,
					EntityID:    "p_own",
					OwnerUserID: "usr_t1",
					SchoolID:    "sch_01",
				}},
				otherTeacherKey: {{
					EntityType:  repository.AttachmentEntityPaperScanPage,
					EntityID:    "p_other",
					OwnerUserID: "usr_t2",
					SchoolID:    "sch_01",
				}},
			},
		}

		// 1. Dirty leave-attachment page must be rejected at ConfirmPaperScanBatch before calling ConfirmPaperScanBatchSubmissions.
		dirtyBase := newMemPaperScanStore()
		dirtyStore := &recordingPaperScanConfirmStore{memPaperScanStore: dirtyBase}
		dirtyBase.batches["psb_dirty"] = repository.PaperScanBatchRecord{
			ID: "psb_dirty", SchoolID: "sch_01", ClassID: "cls_01", AssignmentID: "asg_01", TeacherUserID: "usr_t1", Status: "draft",
		}
		dirtyBase.pages["psb_dirty"] = []repository.PaperScanPageRecord{
			{ID: "p_dirty", BatchID: "psb_dirty", SchoolID: "sch_01", FileKey: dirtyLeaveKey, MatchedStudentID: &stu1, MatchStatus: "auto_matched"},
		}
		svcDirty := &PaperScanService{
			repo:             dirtyStore,
			asgRepo:          &stubPaperScanAsgReader{asg: repository.AssignmentRecord{ID: "asg_01", ClassID: "cls_01"}},
			classRepo:        &stubPaperScanClassReader{roster: roster},
			attachmentFinder: finder,
		}
		if _, err := svcDirty.ConfirmPaperScanBatch(context.Background(), teacherA, "psb_dirty"); err == nil {
			t.Fatalf("expected ConfirmPaperScanBatch to reject dirty leave-attachment page")
		}
		if dirtyStore.confirmCalls != 0 {
			t.Fatalf("expected 0 ConfirmPaperScanBatchSubmissions calls for dirty page, got %d", dirtyStore.confirmCalls)
		}

		// 2. Other teacher's homework page must be rejected at ConfirmPaperScanBatch.
		stolenBase := newMemPaperScanStore()
		stolenStore := &recordingPaperScanConfirmStore{memPaperScanStore: stolenBase}
		stolenBase.batches["psb_stolen"] = repository.PaperScanBatchRecord{
			ID: "psb_stolen", SchoolID: "sch_01", ClassID: "cls_01", AssignmentID: "asg_01", TeacherUserID: "usr_t1", Status: "draft",
		}
		stolenBase.pages["psb_stolen"] = []repository.PaperScanPageRecord{
			{ID: "p_stolen", BatchID: "psb_stolen", SchoolID: "sch_01", FileKey: otherTeacherKey, MatchedStudentID: &stu1, MatchStatus: "auto_matched"},
		}
		svcStolen := &PaperScanService{
			repo:             stolenStore,
			asgRepo:          &stubPaperScanAsgReader{asg: repository.AssignmentRecord{ID: "asg_01", ClassID: "cls_01"}},
			classRepo:        &stubPaperScanClassReader{roster: roster},
			attachmentFinder: finder,
		}
		if _, err := svcStolen.ConfirmPaperScanBatch(context.Background(), teacherA, "psb_stolen"); err == nil {
			t.Fatalf("expected ConfirmPaperScanBatch to reject other teacher's homework key")
		}
		if stolenStore.confirmCalls != 0 {
			t.Fatalf("expected 0 ConfirmPaperScanBatchSubmissions calls for stolen page, got %d", stolenStore.confirmCalls)
		}

		// 3. Legitimate same-teacher paper_scan_page -> submission transition succeeds.
		okBase := newMemPaperScanStore()
		okStore := &recordingPaperScanConfirmStore{memPaperScanStore: okBase}
		okBase.batches["psb_ok"] = repository.PaperScanBatchRecord{
			ID: "psb_ok", SchoolID: "sch_01", ClassID: "cls_01", AssignmentID: "asg_01", TeacherUserID: "usr_t1", Status: "draft",
		}
		okBase.pages["psb_ok"] = []repository.PaperScanPageRecord{
			{ID: "p_own", BatchID: "psb_ok", SchoolID: "sch_01", FileKey: ownKey, MatchedStudentID: &stu1, MatchStatus: "auto_matched"},
		}
		svcOK := &PaperScanService{
			repo:             okStore,
			asgRepo:          &stubPaperScanAsgReader{asg: repository.AssignmentRecord{ID: "asg_01", ClassID: "cls_01"}},
			classRepo:        &stubPaperScanClassReader{roster: roster},
			attachmentFinder: finder,
		}
		res, err := svcOK.ConfirmPaperScanBatch(context.Background(), teacherA, "psb_ok")
		if err != nil {
			t.Fatalf("expected legitimate same-owner confirm to succeed, got %v", err)
		}
		if okStore.confirmCalls != 1 || len(res.Submissions) != 1 {
			t.Fatalf("expected 1 archived submission and 1 confirm call, got calls=%d res=%+v", okStore.confirmCalls, res)
		}

		// 4. Legitimate school admin confirming same-school teacher's batch succeeds.
		adminBase := newMemPaperScanStore()
		adminStore := &recordingPaperScanConfirmStore{memPaperScanStore: adminBase}
		adminBase.batches["psb_admin"] = repository.PaperScanBatchRecord{
			ID: "psb_admin", SchoolID: "sch_01", ClassID: "cls_01", AssignmentID: "asg_01", TeacherUserID: "usr_t1", Status: "draft",
		}
		adminBase.pages["psb_admin"] = []repository.PaperScanPageRecord{
			{ID: "p_own", BatchID: "psb_admin", SchoolID: "sch_01", FileKey: ownKey, MatchedStudentID: &stu1, MatchStatus: "auto_matched"},
		}
		svcAdmin := &PaperScanService{
			repo:             adminStore,
			asgRepo:          &stubPaperScanAsgReader{asg: repository.AssignmentRecord{ID: "asg_01", ClassID: "cls_01"}},
			classRepo:        &stubPaperScanClassReader{roster: roster},
			attachmentFinder: finder,
		}
		if _, err := svcAdmin.ConfirmPaperScanBatch(context.Background(), adminA, "psb_admin"); err != nil {
			t.Fatalf("expected same-school admin confirm to succeed, got %v", err)
		}
		if adminStore.confirmCalls != 1 {
			t.Fatalf("expected 1 confirm call for admin archival, got %d", adminStore.confirmCalls)
		}
	})
}

func TestPaperScanService_ExtractHeaderWithVisionOCR_SecurityBoundary(t *testing.T) {
	t.Cleanup(ai.EnableLoopbackForTest())

	var aiCalls atomic.Int64
	aiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		aiCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"studentNo\":\"20260801\",\"studentName\":\"林一鸣\",\"headerText\":\"ok\"}"}}]}`))
	}))
	defer aiSrv.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: string(ai.ProviderOpenAI),
		OpenAIAPIKey:    "sk-test-sec-ocr",
		OpenAIBaseURL:   aiSrv.URL,
	}, aiSrv.Client())

	pngBytes, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")

	var storageCalls atomic.Int64
	svc := &PaperScanService{
		aiRegistry: reg,
		store: &stubAttachmentStore{
			headFn: func(_ context.Context, key string) (*storage.ObjectSummary, error) {
				storageCalls.Add(1)
				return &storage.ObjectSummary{
					Key:         key,
					Filename:    "x.png",
					Size:        int64(len(pngBytes)),
					ContentType: "image/png",
				}, nil
			},
			openFn: func(_ context.Context, key string) (io.ReadSeekCloser, *storage.ObjectSummary, error) {
				storageCalls.Add(1)
				return nopReadSeekCloser{bytes.NewReader(pngBytes)}, &storage.ObjectSummary{
					Key:         key,
					Filename:    "x.png",
					Size:        int64(len(pngBytes)),
					ContentType: "image/png",
				}, nil
			},
		},
	}

	ctxSch1 := ai.WithCallMeta(context.Background(), ai.CallMeta{SchoolID: "sch_01", UserID: "usr_t1", Role: "teacher"})

	// Non-homework category must be rejected BEFORE storage read.
	if _, _, _, ok := svc.extractHeaderWithVisionOCR(ctxSch1, "schools/sch_01/leave-attachments/usr_p1/note.png", "image/png"); ok {
		t.Fatalf("expected leave-attachments key to be rejected by extractHeaderWithVisionOCR")
	}
	// Cross-school homework key must be rejected BEFORE storage read.
	if _, _, _, ok := svc.extractHeaderWithVisionOCR(ctxSch1, "schools/sch_02/homework/usr_t2/scan.png", "image/png"); ok {
		t.Fatalf("expected cross-school key to be rejected by extractHeaderWithVisionOCR")
	}
	if storageCalls.Load() != 0 || aiCalls.Load() != 0 {
		t.Fatalf("expected 0 storage and 0 AI calls for rejected OCR keys, got storage=%d ai=%d", storageCalls.Load(), aiCalls.Load())
	}

	// Valid same-school homework key succeeds.
	if _, stuNo, _, ok := svc.extractHeaderWithVisionOCR(ctxSch1, "schools/sch_01/homework/usr_t1/scan.png", "image/png"); !ok || stuNo != "20260801" {
		t.Fatalf("expected valid same-school homework key to succeed, got ok=%v stuNo=%q", ok, stuNo)
	}
	if aiCalls.Load() != 1 {
		t.Fatalf("expected 1 AI call for valid key, got %d", aiCalls.Load())
	}
}
