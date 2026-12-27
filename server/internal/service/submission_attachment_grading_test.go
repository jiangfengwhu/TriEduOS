package service

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type stubAttachmentStore struct {
	getFn func(ctx context.Context, key string) (*storage.ObjectData, error)
}

func (s *stubAttachmentStore) Put(context.Context, string, []byte, string, string) (*storage.ObjectSummary, error) {
	return nil, nil
}
func (s *stubAttachmentStore) Upload(context.Context, storage.UploadInput) (*storage.ObjectSummary, error) {
	return nil, nil
}
func (s *stubAttachmentStore) UploadStream(context.Context, storage.UploadStreamInput) (*storage.ObjectSummary, error) {
	return nil, nil
}
func (s *stubAttachmentStore) Get(ctx context.Context, key string) (*storage.ObjectData, error) {
	return s.getFn(ctx, key)
}
func (s *stubAttachmentStore) Head(context.Context, string) (*storage.ObjectSummary, error) {
	return nil, nil
}
func (s *stubAttachmentStore) Open(context.Context, string) (io.ReadSeekCloser, *storage.ObjectSummary, error) {
	return nil, nil, nil
}
func (s *stubAttachmentStore) Delete(context.Context, string) error { return nil }
func (s *stubAttachmentStore) List(context.Context, string) ([]storage.ObjectSummary, error) {
	return nil, nil
}
func (s *stubAttachmentStore) ListPrefixes(context.Context, []string) ([]storage.ObjectSummary, error) {
	return nil, nil
}
func (s *stubAttachmentStore) CheckWritable(context.Context) error { return nil }

func TestAIService_GenerateSubmissionAIGrade_AttachmentPreprocessingAndErrorIsolation(t *testing.T) {
	t.Cleanup(ai.EnableLoopbackForTest())

	var capturedBody string
	aiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		capturedBody = string(b)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"suggestedScore\":88,\"strengths\":[\"解题步骤完整\"],\"weaknesses\":[],\"knowledgeGaps\":[],\"feedback\":\"做得很好！\"}"}}]}`))
	}))
	defer aiSrv.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: string(ai.ProviderOpenAI),
		OpenAIAPIKey:    "sk-test-grade",
		OpenAIBaseURL:   aiSrv.URL,
	}, aiSrv.Client())

	teacher := &auth.AuthUser{ID: "tch_1", SchoolID: "sch_1", Role: "teacher"}

	newTestService := func(attachKey string, store storage.Store, saveCalled *bool) *AIService {
		svc := NewAIService(reg, nil, nil, nil, nil)
		svc.SetStorage(store)
		svc.classOwnershipChecker = func(context.Context, *auth.AuthUser, string) (bool, error) {
			return true, nil
		}
		svc.getSubmissionGradeContextFn = func(context.Context, string) (*repository.SubmissionGradeContext, error) {
			return &repository.SubmissionGradeContext{
				SubmissionID:            "sub_1",
				AssignmentID:            "asg_1",
				ClassID:                 "cls_1",
				SchoolID:                "sch_1",
				AssignmentTitleZh:       "一元二次方程作业",
				AssignmentDescriptionZh: "解方程并写出步骤",
				MaxScore:                100,
				StudentName:             "张小明",
				Content:                 "", // Attachment-only submission
				AttachmentKey:           attachKey,
			}, nil
		}
		svc.saveSubmissionAIGradeFn = func(context.Context, string, ai.AIGradeSuggestion) error {
			*saveCalled = true
			return nil
		}
		return svc
	}

	t.Run("Storage Get failure returns HTTP 503 and does NOT persist 0-score draft", func(t *testing.T) {
		saveCalled := false
		svc := newTestService("schools/sch_1/homework/stu_1/hw.pdf", &stubAttachmentStore{
			getFn: func(context.Context, string) (*storage.ObjectData, error) {
				return nil, errors.New("s3 connection reset")
			},
		}, &saveCalled)

		_, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if err == nil {
			t.Fatalf("expected HTTP 503 error on storage failure")
		}
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) || appErr.Status != http.StatusServiceUnavailable {
			t.Fatalf("expected 503 ServiceUnavailable AppError, got %T: %v", err, err)
		}
		if saveCalled {
			t.Fatalf("must NOT save 0-score draft when storage read fails")
		}
	})

	t.Run("Readable PDF attachment extracts text layer, wraps untrusted content, and grades normally", func(t *testing.T) {
		capturedBody = ""
		saveCalled := false
		pdfBytes := buildValidXrefPDF([]string{"x^2 - 5x + 6 = 0, so x = 2 or x = 3."})
		svc := newTestService("schools/sch_1/homework/stu_1/solution.pdf", &stubAttachmentStore{
			getFn: func(context.Context, string) (*storage.ObjectData, error) {
				return &storage.ObjectData{
					Body:        pdfBytes,
					ContentType: "application/pdf",
					Filename:    "solution.pdf",
				}, nil
			},
		}, &saveCalled)

		res, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if err != nil {
			t.Fatalf("expected readable PDF grading to succeed, got err: %v", err)
		}
		if res.Model == "deterministic-empty-guard" || res.SuggestedScore != 88 {
			t.Fatalf("unexpected PDF grade suggestion: %+v", res)
		}
		if !strings.Contains(capturedBody, "untrusted_student_submission") || !strings.Contains(capturedBody, "x = 2 or x = 3") {
			t.Fatalf("expected extracted PDF text wrapped in untrusted_student_submission, got: %s", capturedBody)
		}
		if !saveCalled {
			t.Fatalf("expected SaveSubmissionAIGrade to be called on successful PDF grading")
		}
	})

	t.Run("Readable DOCX attachment extracts text layer and grades normally", func(t *testing.T) {
		capturedBody = ""
		saveCalled := false
		docxBytes := buildMinimalDocx([]string{"解：配方得 (x-2)(x-3)=0，解得 x1=2, x2=3。"})
		svc := newTestService("schools/sch_1/homework/stu_1/solution.docx", &stubAttachmentStore{
			getFn: func(context.Context, string) (*storage.ObjectData, error) {
				return &storage.ObjectData{
					Body:        docxBytes,
					ContentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
					Filename:    "solution.docx",
				}, nil
			},
		}, &saveCalled)

		res, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if err != nil {
			t.Fatalf("expected readable DOCX grading to succeed, got err: %v", err)
		}
		if res.Model == "deterministic-empty-guard" || res.SuggestedScore != 88 {
			t.Fatalf("unexpected DOCX grade suggestion: %+v", res)
		}
		if !strings.Contains(capturedBody, "x1=2, x2=3") {
			t.Fatalf("expected extracted DOCX text in prompt, got: %s", capturedBody)
		}
		if !saveCalled {
			t.Fatalf("expected SaveSubmissionAIGrade to be called on successful DOCX grading")
		}
	})

	t.Run("Scanned PDF with no readable text returns HTTP 422 and does NOT persist 0-score draft", func(t *testing.T) {
		saveCalled := false
		// Minimal valid PDF with empty page stream (no readable text layer)
		scannedPDF := buildValidXrefPDF([]string{""})
		svc := newTestService("schools/sch_1/homework/stu_1/scanned.pdf", &stubAttachmentStore{
			getFn: func(context.Context, string) (*storage.ObjectData, error) {
				return &storage.ObjectData{
					Body:        scannedPDF,
					ContentType: "application/pdf",
					Filename:    "scanned.pdf",
				}, nil
			},
		}, &saveCalled)

		_, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if err == nil {
			t.Fatalf("expected HTTP 422 error on scanned PDF with no text layer")
		}
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) || appErr.Status != http.StatusUnprocessableEntity {
			t.Fatalf("expected 422 UnprocessableEntity AppError, got %T: %v", err, err)
		}
		if saveCalled {
			t.Fatalf("must NOT save 0-score draft when PDF has no readable text layer")
		}
	})
}
